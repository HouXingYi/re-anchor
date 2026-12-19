"""CSS-First 选择器 Agent（`operation="selector"`）单元测试。"""

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.schemas.selector import (
    SelectorAdvice,
    SelectorInput,
    TextFilter,
    validate_selector_advice,
)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("RA_MODEL_MODE", "fixture")
    return TestClient(create_app())


def test_selector_validation_blocks_dangerous_and_nonstandard_css():
    """拦截 html/body/*、非标准 :contains() 伪类以及误泄漏的 data-ra-picked 临时属性。"""
    req = SelectorInput(
        operation="selector",
        intent="屏蔽卡片",
        url="https://www.bilibili.com/",
        domTree="<main><div class='card'>广告</div></main>",
    )
    for bad in [
        "html",
        " body ",
        "*",
        ".card:contains('广告')",
        ".card[data-ra-picked='1']",
        "input[type='password']",
    ]:
        with pytest.raises(ValueError):
            validate_selector_advice(
                req,
                SelectorAdvice(status="ready", selector=bad, reason="测试"),
                "external",
            )

    ok = validate_selector_advice(
        req,
        SelectorAdvice(
            status="ready",
            selector=".card:not(:first-of-type)",
            textFilter=TextFilter(op="contains", value="广告"),
            name="广告卡片",
            reason="匹配含广告字样的同类卡片",
        ),
        "external",
    )
    assert ok.status == "ready"
    assert ok.selector == ".card:not(:first-of-type)"
    assert ok.textFilter and ok.textFilter.op == "contains" and ok.textFilter.value == "广告"


def test_selector_endpoint_fixture_rewrites_multi_and_text_filter(client):
    """验证 /analyze (operation=selector) 在离线模式下支持多选泛化、前 N 项与文本过滤。"""
    base = {
        "operation": "selector",
        "url": "https://www.bilibili.com/",
        "currentSelector": "#feed > div.bili-video-card:nth-of-type(3)",
        "domTree": "<main id='feed'><div class='bili-video-card'>广告</div></main>",
    }
    all_res = client.post("/analyze", json=base | {"intent": "屏蔽所有同类卡片"})
    assert all_res.status_code == 200
    assert all_res.json()["selector"] == "#feed > div.bili-video-card"

    ad_res = client.post("/analyze", json=base | {"intent": "只屏蔽带广告标签的卡片"})
    assert ad_res.status_code == 200
    body = ad_res.json()
    assert body["selector"] == "#feed > div.bili-video-card"
    assert body["textFilter"] == {"op": "contains", "value": "广告"}

    take_res = client.post("/analyze", json=base | {"intent": "屏蔽前 5 张卡片"})
    assert take_res.status_code == 200
    assert take_res.json()["selector"] == "#feed > div.bili-video-card:nth-of-type(-n+5)"
