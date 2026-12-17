"""Kimi OpenAI 兼容推理协议、密钥加载与 `X-RA-Trace` 隐私回执测试。

测试特点（无真实网络请求、无真实 API Key）：
- 通过 `httpx.MockTransport` 替换 `ProviderClient` 底层传输，真实走完 FastAPI -> Pydantic-AI ->
  OpenAI SDK -> `ProviderClient` -> `validate_advice` 全链路；
- 重点验证：本地密钥热重载与防泄露、多模态报文白名单组装、严格 JSON Schema 约束、
  过期节点编号不重试直接 422、上游错误状态码与损坏输出的脱敏回执、CLI 只读 `/v1/models` 检查。
"""

import json
from base64 import urlsafe_b64decode

import httpx
import pytest
from fastapi.testclient import TestClient

from app.cli.kimi_check import verify
from app.core.config import ModelConfig
from app.main import app
from app.services.transport import ProviderClient


@pytest.fixture
def secret(tmp_path, monkeypatch):
    """在临时目录隔离密钥文件路径并清理相关环境变量，避免污染或读取宿主真实 `.secrets/kimi.key`。"""
    path = tmp_path / "kimi.key"
    monkeypatch.setenv("RA_MODEL_KEY_FILE", str(path))
    for name in ("RA_MODEL_MODE", "RA_MODEL_ID", "RA_MODEL_PROVIDER"):
        monkeypatch.delenv(name, raising=False)
    return path


def receipt(response):
    """解码并断言响应头 `X-RA-Trace` 符合长度限制、字段白名单与零敏感信息泄露约束。"""
    header = response.headers["X-RA-Trace"]
    assert len(header) <= 5120
    raw = urlsafe_b64decode(header).decode("utf-8")
    # 严禁将推理思考过程、API 密钥、视口图片、DOM 属性或测试标记写进回执头。
    for private in (
        "internal-only",
        "local-model-test",
        "data:image/",
        "data-ra-id",
        "known-answer",
    ):
        assert private not in raw
    meta = json.loads(raw)
    assert meta.keys() <= {
        "mode",
        "provider",
        "attempted",
        "httpStatus",
        "networkError",
        "connectionRetries",
        "errorCode",
    }
    return meta


def test_empty_key_is_off_and_key_reload_is_local(secret):
    """验证密钥文件缺失/空白时自动降级为 `off`，写入合法密钥（含 UTF-8 BOM）即时热生效且不泄露密钥。"""
    client = TestClient(app)
    assert client.get("/health").json()["mode"] == "off"
    secret.write_text("   ", encoding="utf-8")
    assert client.get("/health").json()["mode"] == "off"
    secret.write_text("mock-secret\n", encoding="utf-8-sig")
    config = client.get("/health")
    assert config.json() == {
        "status": "ok",
        "provider": "kimi",
        "model": "kimi-k3.1-pro",
        "mode": "external",
    }
    assert "mock-secret" not in config.text + repr(ModelConfig.load())
    secret.unlink()
    assert client.get("/health").json()["mode"] == "off"


def test_fixture_never_reads_key(secret, monkeypatch):
    """验证 `fixture` 模式即使本地存在密钥文件也不会加载凭据。"""
    monkeypatch.setenv("RA_MODEL_MODE", "fixture")
    secret.write_text("mock-secret")
    assert not ModelConfig.load().key


def evidence():
    """构造含合法 JPEG 视口图和单个按钮元素的最小 `/analyze` 请求样本。"""
    return {
        "operation": "configure",
        "url": "https://example.com/a?page=10#edit",
        "intent": "屏蔽编辑",
        "snapshot": {"viewport": "data:image/jpeg;base64,/9j/AA=="},
        "elements": [
            {
                "id": "44",
                "name": "编辑",
                "role": "button",
                "region": "商品",
                "context": "商品 1",
                "rect": {"x": 125, "y": -10, "width": 80, "height": 30},
            }
        ],
    }


def test_fixture_and_disabled(secret, monkeypatch):
    """验证 `off` 模式返回 503 + `AI_DISABLED`，切换到 `fixture` 后不触网且正确返回模拟结果。"""
    client = TestClient(app)
    disabled = client.post("/analyze", json=evidence())
    assert disabled.status_code == 503
    assert receipt(disabled)["errorCode"] == "AI_DISABLED"
    assert not receipt(disabled)["attempted"]
    monkeypatch.setenv("RA_MODEL_MODE", "fixture")
    response = client.post("/analyze", json=evidence())
    info = receipt(response)
    assert info["mode"] == "fixture" and not info["attempted"]
    assert info == {"mode": "fixture", "provider": "kimi", "attempted": False}
    assert response.json()["source"] == "fixture"
    assert response.json()["groups"] == [{"name": "编辑", "ids": ["44"]}]


@pytest.mark.parametrize("operation", ["capture", "repair", "test"])
def test_removed_operations_never_reach_the_model(secret, monkeypatch, operation):
    """验证已废弃的非 `configure` 操作在 Pydantic 入参校验层即被拦截，绝不触发外部模型调用。"""
    calls = stub_kimi(secret, monkeypatch, {})
    data = evidence() | {"operation": operation, "before": {"fingerprint": {}}}
    rejected = TestClient(app).post("/analyze", json=data)
    assert rejected.status_code == 422
    assert receipt(rejected)["errorCode"] == "INVALID_INPUT"
    assert not calls


@pytest.mark.parametrize(
    "image",
    [
        "https://example.com/",
        "data:image/jpeg;base64,AA==",
        "data:image/png;base64,/9j/AA==",
        "data:image/png;base64,#",
    ],
)
def test_invalid_screenshots_are_rejected_before_request(secret, monkeypatch, image):
    """验证远程图片链接、魔数不符或非法 Base64 截图在请求模型前即被 422 拒绝。"""
    calls = stub_kimi(secret, monkeypatch, {})
    data = evidence() | {"snapshot": {"viewport": image}}
    rejected = TestClient(app).post("/analyze", json=data)
    assert rejected.status_code == 422
    assert receipt(rejected)["errorCode"] == "INVALID_INPUT"
    assert not receipt(rejected)["attempted"]
    assert not calls


def stub_kimi(secret, monkeypatch, result, *, transport=None):
    """为 `app.services.provider.ProviderClient` 注入内存 Mock 传输，捕获请求并模拟 Kimi 响应。"""
    secret.write_text("local-model-test")
    calls = []

    def reply(request):
        calls.append(request)
        message = {
            "role": "assistant",
            "reasoning_content": "internal-only",
            "content": json.dumps(result),
        }
        return httpx.Response(
            200,
            headers={"x-msh-request-id": "provider-request-42"},
            json={
                "id": "turn1",
                "created": 1,
                "model": "kimi-k3.1-pro-serving-version",
                "usage": {"prompt_tokens": 456, "completion_tokens": 128, "total_tokens": 584},
                "object": "chat.completion",
                "choices": [{"index": 0, "message": message, "finish_reason": "stop"}],
            },
        )

    def client(**options):
        return ProviderClient(**options, transport=httpx.MockTransport(transport or reply))

    monkeypatch.setattr("app.services.provider.ProviderClient", client)
    return calls


def test_configure_one_call_includes_edits_and_ignores_surplus_snapshot_fields(secret, monkeypatch):
    """验证完整外部调用仅发出 1 次请求，携带严格 JSON Schema 与多模态图，并剥离冗余快照/思考链内容。"""
    result = {
        "status": "found",
        "reason": "新增编辑按钮",
        "action": "append",
        "groups": [{"name": "编辑", "ids": ["44"]}],
    }
    calls = stub_kimi(secret, monkeypatch, result)
    data = evidence()
    data["snapshot"].update(expected=["known-answer"], html='<button data-ra-id="123"/>')
    data["candidates"] = []
    data["draft"] = {
        "activeIndex": 0,
        "pattern": "^https://example[.]com/a.*",
        "targets": [
            {
                "name": "删除",
                "fingerprint": {"target": {"css": [".manual"]}},
                "mask": "blur",
            }
        ],
    }
    data["history"] = [
        {"role": "user", "content": "删除要模糊"},
        {"role": "assistant", "content": "请核对高亮"},
    ]
    response = TestClient(app).post("/analyze", json=data)
    assert response.status_code == 200, response.text
    assert response.json()["groups"] == result["groups"]
    assert receipt(response) == {
        "mode": "external",
        "provider": "kimi",
        "attempted": True,
        "httpStatus": 200,
        "connectionRetries": 0,
    }
    assert response.json()["source"] == "external"
    assert len(calls) == 1
    assert str(calls[0].url) == "https://api.moonshot.cn/v1/chat/completions"
    assert calls[0].headers["authorization"] == "Bearer local-model-test"
    body = json.loads(calls[0].content)
    assert body["model"] == "kimi-k3.1-pro"
    assert body["response_format"]["type"] == "json_schema"
    assert body["response_format"]["json_schema"]["strict"]
    parts = body["messages"][-1]["content"]
    meta = json.loads(parts[0]["text"])
    for key in ("draft", "history", "elements", "intent", "url"):
        assert meta[key] == data[key]
    assert "correction" not in meta
    assert "known-answer" not in str(body)
    assert "data-ra-id" not in str(parts)
    assert "fingerprint" not in meta
    assert [p["image_url"]["url"] for p in parts if p["type"] == "image_url"] == [
        data["snapshot"]["viewport"]
    ]
    assert "internal-only" not in response.text


def test_configure_choice_schema_and_visible_labels(secret, monkeypatch):
    """验证传给模型的 JSON Schema 约束了 `choices.maxItems == 3`，且合法可见选项能透传返回。"""
    result = {
        "status": "clarify",
        "reason": "顶部有两排可选内容。",
        "question": "想屏蔽哪一排？",
        "choices": [
            {"id": "element_1", "label": "搜索框和登录按钮那一排"},
            {"id": "element_2", "label": "全部、推荐等分类那一排"},
        ],
    }
    calls = stub_kimi(secret, monkeypatch, result)
    data = evidence() | {
        "operation": "configure",
        "intent": "屏蔽顶部导航",
        "elements": [
            {
                "id": item["id"],
                "kind": "region",
                "name": name,
                "role": role,
                "region": "",
                "context": item["label"],
                "rect": {"x": 0, "y": i * 56, "width": 900, "height": 56},
            }
            for i, (item, name, role) in enumerate(
                zip(result["choices"], ["页眉", "分类栏"], ["banner", "tablist"], strict=True)
            )
        ],
    }
    reply = TestClient(app).post("/analyze", json=data).json()
    assert reply["choices"] == result["choices"]
    assert reply["status"] == "clarify" and not reply["groups"]
    assert len(calls) == 1
    schema = json.loads(calls[0].content)["response_format"]["json_schema"]["schema"]
    assert schema["properties"]["choices"]["maxItems"] == 3


def test_configure_correction_only_uses_current_regions_and_one_model_call(secret, monkeypatch):
    """验证纠错轮次允许子节点排在父区域之前，且单次请求即把最新 `elements` 与 `correction` 送入模型。"""
    result = {
        "status": "found",
        "reason": "选中了工具栏",
        "action": "append",
        "groups": [{"name": "工具栏", "ids": ["bar"]}],
    }
    calls = stub_kimi(secret, monkeypatch, result)
    top = {
        "id": "bar",
        "role": "toolbar",
        "name": "工具栏",
        "kind": "region",
        "context": "新建、打印",
        "region": "",
        "rect": {"x": 0, "y": 0, "width": 900, "height": 48},
    }
    child = {
        "id": "print",
        "parentId": "bar",
        "role": "button",
        "name": "打印",
        "context": "",
        "region": "工具栏",
        "rect": {"x": 200, "y": 8, "width": 50, "height": 32},
    }
    data = evidence() | {
        "operation": "configure",
        "intent": "屏蔽工具栏",
        "elements": [child, top],
        "correction": {"reason": "stale", "failedGroups": ["工具栏"]},
    }
    response = TestClient(app).post("/analyze", json=data)
    assert response.status_code == 200, response.text
    assert response.json()["groups"] == result["groups"]
    assert len(calls) == 1
    body = json.loads(calls[0].content)
    meta = json.loads(body["messages"][-1]["content"][0]["text"])
    assert meta["elements"] == [child, top]
    assert meta["correction"] == data["correction"]
    assert "data-ra-id" not in str(body)


def test_configure_stale_page_ids_are_rejected_without_retry(secret, monkeypatch):
    """验证模型编造或复用过期节点编号时，立刻返回 422 `INVALID_EVIDENCE` 且绝不自动重调模型。"""
    result = {
        "status": "found",
        "reason": "编辑",
        "action": "append",
        "groups": [{"name": "编辑", "ids": ["stale"]}],
    }
    calls = stub_kimi(secret, monkeypatch, result)
    response = TestClient(app).post("/analyze", json=evidence())
    assert response.status_code == 422
    assert response.json() == {"code": "INVALID_EVIDENCE"}
    info = receipt(response)
    assert info["errorCode"] == "INVALID_EVIDENCE"
    assert info["httpStatus"] == 200
    assert len(calls) == 1


@pytest.mark.parametrize("status", [200, 302, 401])
def test_model_list_stays_on_provider_and_hides_errors(secret, status):
    """验证 `verify()` 只发空体 `GET /v1/models`、禁止跟随重定向，且错误提示不泄露密钥或上游正文。"""
    secret.write_text("test-only")
    requests = []

    def reply(request):
        requests.append(request)
        return httpx.Response(
            status,
            headers={"Location": "https://example.invalid/redirect"},
            json={"data": [{"id": "kimi-k3.1-pro"}], "message": "test-only"},
        )

    with httpx.Client(transport=httpx.MockTransport(reply), follow_redirects=True) as client:
        if status == 200:
            diagnostic = verify(ModelConfig.load(), client)
            assert "kimi-k3.1-pro" in diagnostic
        else:
            with pytest.raises(ValueError) as failure:
                verify(ModelConfig.load(), client)
            diagnostic = str(failure.value)
    assert "test-only" not in diagnostic
    assert len(requests) == 1
    assert requests[0].method == "GET"
    assert str(requests[0].url) == "https://api.moonshot.cn/v1/models"
    assert not requests[0].content


def test_http_error_includes_provider_status_without_private_fields(secret, monkeypatch):
    """验证上游返回 HTTP 429 时响应 503、回执记录 `PROVIDER_HTTP` + `httpStatus=429` 且脱敏。"""

    def reject(request):
        return httpx.Response(
            429,
            headers={"X-Request-Id": "rejected123"},
            json={"error": {"message": "internal-only local-model-test"}},
        )

    stub_kimi(secret, monkeypatch, {}, transport=reject)
    response = TestClient(app).post("/analyze", json=evidence())
    assert response.status_code == 503
    info = receipt(response)
    assert info["errorCode"] == "PROVIDER_HTTP"
    assert info["attempted"] and info["httpStatus"] == 429
    assert "content" not in info and "inputTokens" not in info


def test_transport_failure_is_not_a_provider_receipt(secret, monkeypatch):
    """验证无法证明停留在建连握手阶段的 `ConnectError` 不会盲目重放 POST，并归类为 `PROVIDER_NETWORK`。"""
    attempts = []

    def disconnect(request):
        attempts.append(request.method)
        raise httpx.ConnectError("internal-only", request=request)

    stub_kimi(secret, monkeypatch, {}, transport=disconnect)
    response = TestClient(app).post("/analyze", json=evidence())
    assert response.status_code == 503
    info = receipt(response)
    assert info["attempted"] and info["errorCode"] == "PROVIDER_NETWORK"
    # MockTransport 未发出 httpcore 的建连失败事件，无法证实尚未发包，因此禁止重放 POST。
    assert attempts == ["POST"] and info["connectionRetries"] == 0
    assert info["networkError"] == "connect"
    assert "httpStatus" not in info and "requestId" not in info


def test_single_target_keeps_current_selection_in_the_multimodal_request(secret, monkeypatch):
    """验证单目标模式自动拼接专属 Prompt，并在多模态报文中保留 `selection` 与 PNG 视口图。"""
    data = evidence()
    data["singleTarget"] = True
    data["selection"] = {key: data["elements"][0][key] for key in ("id", "name", "role", "rect")}
    data["intent"] = "我刚点中的这个"
    data["snapshot"] = {"viewport": "data:image/png;base64,iVBORw0KGgo="}
    result = {"status": "found", "reason": "编辑按钮", "groups": [{"name": "编辑", "ids": ["44"]}]}
    calls = stub_kimi(secret, monkeypatch, result)
    response = TestClient(app).post("/analyze", json=data)
    assert response.status_code == 200 and len(calls) == 1
    body = json.loads(calls[0].content)
    assert "一次只配置一条屏蔽规则" in str(body["messages"][0])
    parts = body["messages"][-1]["content"]
    assert json.loads(parts[0]["text"])["selection"] == data["selection"]
    assert parts[-1]["image_url"]["url"] == data["snapshot"]["viewport"]
    assert "appearance" not in body["response_format"]["json_schema"]["schema"]["properties"]


def test_bad_model_output_keeps_provider_receipt_and_never_dumps_reasoning(secret, monkeypatch):
    """验证上游返回 HTTP 200 但 JSON 不满足 `Advice` 契约时归类为 `PROVIDER_OUTPUT` 且不泄露思考过程。"""
    stub_kimi(secret, monkeypatch, {"reasoning": "internal-only"})
    response = TestClient(app).post("/analyze", json=evidence())
    assert response.status_code == 503
    info = receipt(response)
    assert info["errorCode"] == "PROVIDER_OUTPUT"
    assert info["attempted"] and info["httpStatus"] == 200
    assert "internal-only" not in response.text


def test_invalid_regex_from_the_model_is_visible_to_local_validation(secret, monkeypatch):
    """验证模型产出的原始 `pattern` 透传给客户端做本地正则与跨页校验，Agent 层不擅自篡改。"""
    pattern = "^https://www(?!xxx)question我误入了无意义字符串，需重写"
    result = {"status": "update", "action": "update", "pattern": pattern, "reason": "提议调整范围"}
    stub_kimi(secret, monkeypatch, result)
    response = TestClient(app).post("/analyze", json=evidence())
    info = receipt(response)
    assert info["httpStatus"] == 200 and response.json()["pattern"] == pattern
