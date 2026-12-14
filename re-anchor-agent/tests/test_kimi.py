"""No network calls or real credentials. Exercise the Kimi OpenAI-compatible transport."""

import json

import httpx
import openai
import pytest
from fastapi.testclient import TestClient

from app.check_kimi import verify
from app.config import ModelConfig
from app.main import app


@pytest.fixture
def secret(tmp_path, monkeypatch):
    path = tmp_path / "kimi.key"
    monkeypatch.setenv("RA_MODEL_KEY_FILE", str(path))
    for name in ("RA_MODEL_MODE", "RA_MODEL_ID", "RA_MODEL_PROVIDER"):
        monkeypatch.delenv(name, raising=False)
    return path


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


@pytest.mark.parametrize(
    ("operation", "context", "result"),
    [
        (
            "suggestIntent",
            {"intent": "识别 a@example.test"},
            {
                "kind": "intent",
                "intent": "选择编辑",
                "suggestions": ["逐行"],
                "question": "包含新增行吗？",
            },
        ),
        (
            "compileIntent",
            {"candidates": [{"ref": "c1", "name": "每行", "cardinality": "onePerUnit"}]},
            {
                "kind": "candidates",
                "candidates": [
                    {
                        "ref": "c1",
                        "name": "每行",
                        "cardinality": "onePerUnit",
                        "explanation": "每行取一个",
                    }
                ],
                "question": "符合要求吗？",
            },
        ),
        (
            "assessPath",
            {"steps": [{"action": "click", "intent": "删除"}]},
            {
                "kind": "riskReport",
                "risks": [{"stepNo": 1, "risk": "possibleWrite", "reason": "可能提交"}],
            },
        ),
        (
            "repair",
            {"reasonCode": "MISSING_BUTTON"},
            {"kind": "noProposal", "candidates": [], "question": "请先确认结构"},
        ),
    ],
)
def test_kimi_roundtrip(secret, monkeypatch, operation, context, result):
    secret.write_text("local-model-test")
    requests = []
    client_class = openai.AsyncOpenAI

    def reply(req):
        requests.append(req)
        message = {
            "role": "assistant",
            "reasoning_content": "internal-only",
            "content": json.dumps(result),
        }
        return httpx.Response(
            200,
            json={
                "id": "turn1",
                "created": 1,
                "model": "kimi-k3.1-pro",
                "object": "chat.completion",
                "choices": [{"index": 0, "message": message, "finish_reason": "stop"}],
            },
        )

    def client(**options):
        return client_class(
            **options, http_client=httpx.AsyncClient(transport=httpx.MockTransport(reply))
        )

    monkeypatch.setattr(openai, "AsyncOpenAI", client)
    response = TestClient(app).post(
        "/internal/v1/turns",
        json={
            "jobId": "kimi_test",
            "turn": 1,
            "operation": operation,
            "contractVersion": 1,
            "inputHash": "test",
            "context": context,
        },
    )
    assert len(requests) == 1
    request = requests[0]
    assert str(request.url) == "https://api.moonshot.cn/v1/chat/completions"
    assert request.headers["authorization"] == "Bearer local-model-test"
    data = json.loads(request.content)
    assert data["model"] == "kimi-k3.1-pro"
    assert data["reasoning_effort"] == "low"
    # Test the actual transport payload rather than calling the prompt builder in isolation.
    messages = str(data["messages"])
    assert "禁止索要截图" in messages
    if operation == "suggestIntent":
        assert "以后新增行里的同类控件" in messages
        assert "候选为空是正常的" in messages
        assert "noProposal" not in messages
    if operation == "assessPath":
        assert "noProposal" not in messages
        assert "onePerUnit" not in messages
    assert data["response_format"]["type"] == "json_schema"
    assert data["response_format"]["json_schema"]["strict"] is True
    assert "example.test" not in str(data)
    assert response.status_code == 200, response.text
    assert response.json()["kind"] == result["kind"]
    assert "internal-only" not in response.text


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
