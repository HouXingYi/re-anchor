"""Exercise the offline configuration API. No provider configuration is required."""

import re

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.configure import Advice, ConfigureInput, validate_advice
from app.main import app
from app.models import Condition


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("RA_MODEL_MODE", "fixture")
    return TestClient(app)


def example(intent: str, *names: str):
    url = "https://www.bilibili.com/video/BV123/?spm_id=9"
    return {
        "operation": "configure",
        "url": url,
        "intent": intent,
        "snapshot": {"url": url, "html": "", "expected": []},
        "elements": [
            {
                "id": str(i),
                "role": "button",
                "name": label,
                "region": "工具栏",
                "context": "",
                "rect": {"x": i * 30, "y": 40, "width": 25, "height": 25},
            }
            for i, label in enumerate(names)
        ],
    }


def with_draft(intent):
    return example(intent, "点赞（Q）", "投币", "收藏") | {
        "draft": {
            "pattern": "^https://www[.]bilibili[.]com/video/BV123/.*$",
            "activeIndex": 0,
            "targets": [
                {
                    "name": name,
                    "mask": "transparent",
                    "appearance": {"kind": "none"},
                    "fingerprint": {"intent": name},
                }
                for name in ["点赞", "收藏"]
            ],
        }
    }


def test_video_scope_changes_url_only(client):
    reply = client.post("/analyze", json=with_draft("所有普通视频，包括分 P")).json()
    assert reply["source"] == "fixture"
    assert reply["status"] == reply["action"] == "update"
    assert not reply["groups"] and "mask" not in reply
    pattern = re.compile(reply["pattern"])
    assert pattern.fullmatch("https://www.bilibili.com/video/BV987?p=9#start")
    assert pattern.fullmatch("https://www.bilibili.com/video/av12345/")
    assert not pattern.fullmatch("https://www.bilibili.com/bangumi/play/ep3")
    assert not pattern.fullmatch("https://www.bilibili.com.example/video/BV987")


def test_draft_edits_do_not_reselect_or_reset_other_fields(client):
    reply = client.post("/analyze", json=with_draft("只改收藏为模糊")).json()
    assert reply["action"] == "update"
    assert reply["indices"] == [1] and reply["mask"] == "blur"
    assert not reply["groups"] and "pattern" not in reply
    removed = client.post("/analyze", json=with_draft("去掉点赞")).json()
    assert removed["action"] == "remove" and removed["indices"] == [0]
    added = client.post("/analyze", json=with_draft("追加投币")).json()
    assert added["action"] == "append" and added["groups"] == [{"name": "投币", "ids": ["1"]}]


def test_groups_distinct_actions_and_rows(client):
    controls = example("屏蔽点赞和收藏", "点赞（Q）", "投币", "收藏")
    assert client.post("/analyze", json=controls).json()["groups"] == [
        {"name": "点赞", "ids": ["0"]},
        {"name": "收藏", "ids": ["2"]},
    ]
    rows = example("屏蔽每一行的更多按钮", "待发货", "更多", "更多")
    assert client.post("/analyze", json=rows).json()["groups"] == [
        {"name": "更多", "ids": ["1", "2"]}
    ]
    rows["intent"] = "屏蔽更多"
    assert client.post("/analyze", json=rows).json()["status"] == "clarify"
    rows["intent"] = "屏蔽待发货"
    assert client.post("/analyze", json=rows).json()["groups"] == [{"name": "待发货", "ids": ["0"]}]
    rows["intent"] = "屏蔽包裹明细"
    assert client.post("/analyze", json=rows).json()["status"] == "absent"
    rows["truncated"] = True
    assert client.post("/analyze", json=rows).json()["status"] == "clarify"


def test_scope_and_region_are_independent(client):
    data = example("屏蔽所有视频播放页面的点赞按钮，不要影响评论区的点赞。", "点赞", "点赞", "点赞")
    data["elements"][0]["region"] = "首页 / 视频操作栏"
    data["elements"][1]["region"] = "首页 / 评论区"
    data["elements"][2]["region"] = "首页 / 评论区"
    reply = client.post("/analyze", json=data).json()
    assert reply["groups"] == [{"name": "点赞", "ids": ["0"]}]
    assert re.fullmatch(reply["pattern"], "https://www.bilibili.com/video/av321")


def test_configure_rejects_bad_input_without_echoing_page_data(client):
    evidence = with_draft("do-not-echo")
    bad_inputs = [
        {"history": [{"role": "system", "content": "x"}]},
        {"history": [{"role": "user", "content": "x"}] * 13},
        {"draft": evidence["draft"] | {"activeIndex": 2}},
        {"elements": evidence["elements"] * 2},
        {"elements": [evidence["elements"][0] | {"id": str(i)} for i in range(301)]},
        {"candidates": [{"name": "x", "fingerprint": {}}]},
    ]
    for invalid in bad_inputs:
        response = client.post("/analyze", json=evidence | invalid)
        assert response.status_code == 422
        assert "do-not-echo" not in response.text


def test_advice_cannot_apply_stale_or_ambiguous_mutations():
    config = ConfigureInput.model_validate(with_draft("屏蔽投币"))
    model = Advice(
        status="found", reason="投币", groups=[{"name": "投币", "ids": ["1"]}], mask="blur"
    )
    for invalid in [
        {"groups": []},
        {"groups": model.groups * 2},
        {"indices": [-1]},
        {"indices": [2]},
        {"indices": [1, 1]},
        {"action": "remove"},
        {"status": "update"},
    ]:
        with pytest.raises(ValueError):
            validate_advice(config, model.model_copy(update=invalid), "external")
    model.question = "需要保留收藏吗？"
    safe = validate_advice(config, model, "external")
    assert safe.status == "clarify" and not safe.groups and safe.mask is None


def test_compound_conditions_have_no_nested_or_unbounded_clauses():
    comparison = {"css": ".count", "op": "gte", "value": "1"}
    Condition.model_validate(comparison | {"and": [comparison] * 3})
    for invalid in [[comparison] * 4, [comparison | {"and": []}]]:
        with pytest.raises(ValidationError):
            Condition.model_validate(comparison | {"and": invalid})
