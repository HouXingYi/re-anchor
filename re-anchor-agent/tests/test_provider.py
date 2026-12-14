"""Exercise the real Pydantic AI + OpenAI adapter with a local in-memory transport."""

import json

import httpx
import openai
from fastapi.testclient import TestClient

from app.main import app


def test_provider_roundtrip(monkeypatch, tmp_path):
    key = tmp_path / "temporary_key"
    key.write_text("inert-fixture", encoding="utf-8")
    monkeypatch.setenv("RA_MODEL_KEY_FILE", str(key))
    monkeypatch.setenv("RA_MODEL_ID", "gpt-4o-mini")
    monkeypatch.setenv("RA_MODEL_PROVIDER", "openai")
    monkeypatch.setenv("RA_MODEL_MODE", "external")
    real = openai.AsyncOpenAI
    attempts = []

    def reply(req):
        attempts.append(req.url.path)
        data = json.loads(req.content)
        assert "example.test" not in str(data)
        assert "inert-fixture" not in str(data)
        tool = data["tools"][0]["function"]["name"]
        output = {
            "kind": "intent",
            "intent": "选择商品行的编辑按钮",
            "suggestions": ["选择全部行"],
            "question": "是否包括新商品？",
        }
        message = {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "c1",
                    "type": "function",
                    "function": {"name": tool, "arguments": json.dumps(output)},
                }
            ],
        }
        return httpx.Response(
            200,
            json={
                "id": "fake-1",
                "created": 1,
                "model": data["model"],
                "object": "chat.completion",
                "choices": [{"index": 0, "message": message, "finish_reason": "tool_calls"}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
            },
        )

    def client(**opts):
        return real(**opts, http_client=httpx.AsyncClient(transport=httpx.MockTransport(reply)))

    monkeypatch.setattr(openai, "AsyncOpenAI", client)
    response = TestClient(app).post(
        "/internal/v1/turns",
        json={
            "jobId": "test_provider",
            "turn": 1,
            "operation": "suggestIntent",
            "contractVersion": 1,
            "inputHash": "local",
            "context": {"name": "编辑", "intent": "编辑 a@example.test"},
        },
    )
    assert attempts == ["/v1/chat/completions"]
    assert response.status_code == 200, response.text
    assert response.json()["question"] == "是否包括新商品？"
    assert response.json()["mode"] == "external"
