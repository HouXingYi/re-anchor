"""No network calls or real credentials. Exercise the Kimi OpenAI-compatible transport."""

import json
from base64 import urlsafe_b64decode

import httpx
import pytest
from fastapi.testclient import TestClient

from app.check_kimi import verify
from app.config import ModelConfig
from app.main import app
from app.transport import ProviderClient


@pytest.fixture
def secret(tmp_path, monkeypatch):
    path = tmp_path / "kimi.key"
    monkeypatch.setenv("RA_MODEL_KEY_FILE", str(path))
    for name in ("RA_MODEL_MODE", "RA_MODEL_ID", "RA_MODEL_PROVIDER"):
        monkeypatch.delenv(name, raising=False)
    return path


def receipt(response):
    header = response.headers["X-RA-Trace"]
    assert len(header) <= 5120
    raw = urlsafe_b64decode(header).decode("utf-8")
    for private in (
        "internal-only",
        "local-model-test",
        "data:image/",
        "data-ra-id",
        "known-answer",
    ):
        assert private not in raw
    meta = json.loads(raw)
    assert meta["elapsedMs"] >= 0
    return meta


def test_empty_key_is_off_and_key_reload_is_local(secret):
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
    monkeypatch.setenv("RA_MODEL_MODE", "fixture")
    secret.write_text("mock-secret")
    assert not ModelConfig.load().key


def evidence():
    return {
        "operation": "capture",
        "url": "https://example.com/a?page=10#edit",
        "intent": "屏蔽编辑",
        "snapshot": {
            "url": "https://example.com/a",
            "html": '<button data-ra-id="123">编辑</button>',
            "viewport": "data:image/jpeg;base64,/9j/AA==",
            "crop": "data:image/png;base64,iVBORw0KGgo=",
        },
        "fingerprint": {"target": {"css": ["button"]}},
        "candidates": [],
    }


def test_fixture_and_disabled(secret, monkeypatch):
    client = TestClient(app)
    disabled = client.post("/analyze", json=evidence())
    assert disabled.status_code == 503
    assert receipt(disabled)["errorCode"] == "AI_DISABLED"
    assert not receipt(disabled)["attempted"]
    monkeypatch.setenv("RA_MODEL_MODE", "fixture")
    response = client.post("/analyze", json=evidence())
    info = receipt(response)
    assert info["mode"] == "fixture" and not info["attempted"]
    assert set(info) == {"mode", "model", "provider", "attempted", "elapsedMs"}
    reply = response.json()
    assert reply["source"] == "fixture"
    assert reply["pattern"] == r"^https://example\.com/a\?page=10#edit$"
    for operation in ("test", "repair"):
        data = evidence() | {"operation": operation}
        assert client.post("/analyze", json=data).status_code == 422
        data["before"] = {"snapshot": data["snapshot"], "fingerprint": data["fingerprint"]}
        assert client.post("/analyze", json=data).status_code == 200
    bad = evidence()
    bad["snapshot"]["crop"] = "http://localhost/"
    rejected = client.post("/analyze", json=bad)
    assert rejected.status_code == 422
    assert receipt(rejected)["errorCode"] == "INVALID_INPUT"
    assert not receipt(rejected)["attempted"]


def stub_kimi(secret, monkeypatch, result, *, transport=None):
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

    monkeypatch.setattr("app.provider.ProviderClient", client)
    return calls


@pytest.mark.parametrize("operation", ["capture", "repair", "test"])
def test_multimodal_transport(secret, monkeypatch, operation):
    result = {
        "intent": "屏蔽编辑",
        "candidateIndex": 0,
        "mode": "condition",
        "condition": {
            "css": ".state",
            "op": "equals",
            "value": "待发货",
            "and": [{"css": ".stock", "op": "gt", "value": "3"}],
        },
        "position": None,
        "pattern": "edit",
        "appearance": {"kind": "region", "css": "#editor", "reason": "编辑窗口打开"},
        "css": "button",
        "confidence": 85,
        "reason": "标题匹配",
        "risks": [],
        "question": None,
    }
    calls = stub_kimi(secret, monkeypatch, result)
    data = evidence() | {"operation": operation}
    if operation != "capture":
        data["before"] = {"snapshot": data["snapshot"], "fingerprint": data["fingerprint"]}
    response = TestClient(app).post("/analyze", json=data)
    assert response.status_code == 200, response.text
    assert len(calls) == 1
    call = calls[0]
    assert str(call.url) == "https://api.moonshot.cn/v1/chat/completions"
    assert call.headers["authorization"] == "Bearer local-model-test"
    body = json.loads(call.content)
    assert body["model"] == "kimi-k3.1-pro"
    assert body["response_format"]["type"] == "json_schema"
    assert sum(
        1
        for msg in body["messages"]
        if isinstance(msg["content"], list)
        for part in msg["content"]
        if part["type"] == "image_url"
    ) == (2 if operation == "capture" else 4)
    assert "internal-only" not in response.text
    assert response.json()["confidence"] == 85
    assert response.json()["condition"] == result["condition"]
    info = receipt(response)
    assert info["mode"] == "external" and info["attempted"]
    assert info["provider"] == "kimi" and info["model"] == "kimi-k3.1-pro-serving-version"
    assert info["httpStatus"] == 200 and info["requestId"] == "provider-request-42"
    assert info["completionId"] == "turn1"
    assert info["inputTokens"] == 456 and info["outputTokens"] == 128
    assert json.loads(info["content"]) == result
    assert "errorCode" not in info


def test_configure_one_call_includes_manual_edits_and_no_lab_answers(secret, monkeypatch):
    result = {
        "status": "found",
        "reason": "新增编辑按钮",
        "action": "append",
        "groups": [{"name": "编辑", "ids": ["44"]}],
    }
    calls = stub_kimi(secret, monkeypatch, result)
    data = evidence()
    data["operation"] = "configure"
    data["snapshot"]["expected"] = ["known-answer"]
    data["elements"] = [
        {
            "id": "44",
            "name": "编辑",
            "role": "button",
            "region": "商品",
            "context": "商品 1",
            "rect": {"x": 125, "y": -10, "width": 80, "height": 30},
        }
    ]
    data["draft"] = {
        "activeIndex": 0,
        "pattern": "^https://example[.]com/a.*",
        "targets": [
            {
                "name": "删除",
                "fingerprint": {"target": {"css": [".manual"]}},
                "mask": "blur",
                "appearance": {"kind": "page", "reason": "常驻"},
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
    assert json.loads(receipt(response)["content"]) == result
    assert response.json()["source"] == "external"
    assert len(calls) == 1
    body = json.loads(calls[0].content)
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
    result = {
        "status": "found",
        "reason": "编辑",
        "action": "append",
        "groups": [{"name": "编辑", "ids": ["stale"]}],
    }
    calls = stub_kimi(secret, monkeypatch, result)
    response = TestClient(app).post(
        "/analyze", json=evidence() | {"operation": "configure", "elements": []}
    )
    assert response.status_code == 422
    assert response.json() == {"code": "INVALID_EVIDENCE"}
    info = receipt(response)
    assert info["errorCode"] == "INVALID_EVIDENCE"
    assert info["httpStatus"] == 200 and info["requestId"] == "provider-request-42"
    assert json.loads(info["content"]) == result
    assert len(calls) == 1


@pytest.mark.parametrize("status", [200, 302, 401])
def test_model_list_stays_on_provider_and_hides_errors(secret, status):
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


def test_http_error_includes_provider_status_and_id_without_body(secret, monkeypatch):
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
    assert info["requestId"] == "rejected123"
    assert "content" not in info and "inputTokens" not in info


def test_transport_failure_is_not_a_provider_receipt(secret, monkeypatch):
    attempts = []

    def disconnect(request):
        attempts.append(request.method)
        raise httpx.ConnectError("internal-only", request=request)

    stub_kimi(secret, monkeypatch, {}, transport=disconnect)
    response = TestClient(app).post("/analyze", json=evidence())
    assert response.status_code == 503
    info = receipt(response)
    assert info["attempted"] and info["errorCode"] == "PROVIDER_NETWORK"
    # No trace of a failed connection handshake. Don't replay an ambiguous POST.
    assert attempts == ["POST"] and info["connectionRetries"] == 0
    assert info["networkError"] == "connect"
    assert "httpStatus" not in info and "requestId" not in info


@pytest.mark.parametrize(
    "reason", ["授权 local-model-test", "data:image/jpeg;base64,AA==", "仅" * 920]
)
def test_private_or_oversize_content_is_omitted_but_usage_survives(secret, monkeypatch, reason):
    result = {"status": "absent", "reason": reason}
    stub_kimi(secret, monkeypatch, result)
    response = TestClient(app).post(
        "/analyze", json=evidence() | {"operation": "configure", "elements": []}
    )
    assert response.status_code == 200
    info = receipt(response)
    assert "content" not in info and info["truncated"]
    assert info["inputTokens"] == 456 and info["requestId"] == "provider-request-42"


def test_bad_model_output_keeps_provider_receipt_and_never_dumps_reasoning(secret, monkeypatch):
    stub_kimi(secret, monkeypatch, {"reasoning": "internal-only"})
    response = TestClient(app).post("/analyze", json=evidence())
    assert response.status_code == 503
    info = receipt(response)
    assert info["errorCode"] == "PROVIDER_OUTPUT"
    assert info["attempted"] and info["httpStatus"] == 200
    assert "content" not in info and info["truncated"]
    assert info["inputTokens"] == 456 and info["requestId"] == "provider-request-42"


def test_invalid_regex_from_the_model_is_visible_to_local_validation(secret, monkeypatch):
    pattern = "^https://www(?!xxx)question我误入了无意义字符串，需重写"
    result = {"status": "update", "action": "update", "pattern": pattern, "reason": "提议调整范围"}
    stub_kimi(secret, monkeypatch, result)
    response = TestClient(app).post(
        "/analyze", json=evidence() | {"operation": "configure", "elements": []}
    )
    info = receipt(response)
    assert info["httpStatus"] == 200 and json.loads(info["content"])["pattern"] == pattern
