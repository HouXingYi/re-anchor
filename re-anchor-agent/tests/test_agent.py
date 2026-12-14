import asyncio

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models import Choices, Context
from app.privacy import safe_context
from app.provider import external
from app.service import validate_result

client = TestClient(app)


def call(op, **ctx):
    return client.post(
        "/internal/v1/turns",
        json={
            "jobId": "sample",
            "turn": 1,
            "operation": op,
            "contractVersion": 1,
            "inputHash": "hash",
            "context": ctx,
        },
    )


@pytest.fixture(autouse=True)
def setup(monkeypatch):
    monkeypatch.setenv("RA_MODEL_MODE", "fixture")


def test_intent_and_risk():
    assert client.get("/health").json()["mode"] == "fixture"
    result = call("suggestIntent", name="编辑", hasPeers=True).json()
    assert result["kind"] == "intent" and "新增" in result["question"]
    risk = call(
        "assessPath",
        steps=[{"action": "click", "intent": "删除商品"}, {"action": "click", "intent": "未知"}],
    )
    assert [s["risk"] for s in risk.json()["risks"]] == ["possibleWrite", "unknown"]


def test_inference_bound_to_scope():
    entries = [
        {"ref": "a", "name": "第一行", "cardinality": "one"},
        {"ref": "b", "name": "每行", "cardinality": "onePerUnit"},
    ]
    result = call("compileIntent", scope="one", candidates=entries).json()
    assert [c["ref"] for c in result["candidates"]] == ["a"]
    assert call("repair", candidates=entries).json()["kind"] == "repairProposal"
    assert (
        call("repair", reasonCode="OBJECT_MISSING", candidates=entries).json()["kind"]
        == "noProposal"
    )
    with pytest.raises(ValueError):
        validate_result(
            "compileIntent",
            Context(),
            Choices.model_validate(
                {"kind": "candidates", "candidates": result["candidates"], "question": "确认？"}
            ),
        )


@pytest.mark.parametrize(
    "invalid",
    [
        {"cookie": "secret"},
        {"intent": "token=secret"},
        {"name": "https://site.test/"},
        {"name": "<script>"},
        {"steps": [{"action": "click", "intent": "x", "password": "secret"}]},
    ],
)
def test_closed_input(invalid):
    r = call("suggestIntent", **invalid)
    assert r.status_code == 422 and "secret" not in r.text


def test_mask():
    assert safe_context(Context(name="foo@test.org")).name == "[已隐藏]"


def test_offline(monkeypatch):
    monkeypatch.setenv("RA_MODEL_MODE", "off")
    assert call("suggestIntent").status_code == 503


def test_unconfigured_external(monkeypatch):
    monkeypatch.setenv("RA_MODEL_PROVIDER", "unset")
    with pytest.raises(RuntimeError):
        asyncio.run(external("suggestIntent", Context()))
