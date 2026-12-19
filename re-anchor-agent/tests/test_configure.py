"""离线屏蔽配置接口与防幻觉校验单元测试。

测试范围（不依赖任何外部模型或网络）：
- 在 `RA_MODEL_MODE=fixture` 下覆盖 `/analyze` 的完整端到端 HTTP 流程；
- 校验 URL 范围更新、草稿局部编辑/删除/追加、同类集合分组、单目标采集模式、
  页面区域与子控件层级消歧、轮播图旁组合卡片块、顶部多排澄清与次轮 ID 刷新；
- 直接对 `ConfigureInput` 与 `validate_advice` 施加边界与恶意输入测试，验证防幻觉校验与防信息回显。
"""

import json
import re

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.schemas.configure import Advice, ConfigureInput, validate_advice
from app.services.provider import configure_parts


@pytest.fixture
def client(monkeypatch):
    """构造强制启用本地 `fixture` 模式的 FastAPI 同步测试客户端。"""
    monkeypatch.setenv("RA_MODEL_MODE", "fixture")
    return TestClient(app)


def example(intent: str, *names: str):
    """构造最小可用的 `POST /analyze` 请求载荷，按顺序为每个按钮名称分配临时节点 ID。"""
    url = "https://www.bilibili.com/video/BV123/?spm_id=9"
    return {
        "operation": "configure",
        "url": url,
        "intent": intent,
        "snapshot": {},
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
    """在基础示例上附加包含「点赞」「收藏」两条目标的已有草稿，用于测试增量修改场景。"""
    return example(intent, "点赞（Q）", "投币", "收藏") | {
        "draft": {
            "pattern": "^https://www[.]bilibili[.]com/video/BV123/.*$",
            "activeIndex": 0,
            "targets": [
                {
                    "name": name,
                    "mask": "transparent",
                    "fingerprint": {"intent": name},
                }
                for name in ["点赞", "收藏"]
            ],
        }
    }


def test_video_scope_changes_url_only(client):
    """验证仅修改生效页面范围时，只更新 `pattern`、不动元素分组与屏蔽样式，且正则严格锚定域名与路径。"""
    reply = client.post("/analyze", json=with_draft("所有普通视频，包括分 P")).json()
    assert reply["source"] == "fixture"
    assert reply["status"] == reply["action"] == "update"
    assert not reply["groups"] and "mask" not in reply
    pattern = re.compile(reply["pattern"])
    assert pattern.fullmatch("https://www.bilibili.com/video/BV987?p=9#start")
    assert pattern.fullmatch("https://www.bilibili.com/video/av12345/")
    assert not pattern.fullmatch("https://www.bilibili.com/bangumi/play/ep3")
    # 域名必须精确转义锚定，防止 `www.bilibili.com.example` 类恶意后缀绕过匹配。
    assert not pattern.fullmatch("https://www.bilibili.com.example/video/BV987")


def test_draft_edits_do_not_reselect_or_reset_other_fields(client):
    """验证对已有草稿执行改样式、移除、追加时互不干扰，不会误重置其他字段或重选已有元素。"""
    reply = client.post("/analyze", json=with_draft("只改收藏为模糊")).json()
    assert reply["action"] == "update"
    assert reply["indices"] == [1] and reply["mask"] == "blur"
    assert not reply["groups"] and "pattern" not in reply
    removed = client.post("/analyze", json=with_draft("去掉点赞")).json()
    assert removed["action"] == "remove" and removed["indices"] == [0]
    added = client.post("/analyze", json=with_draft("追加投币")).json()
    assert added["action"] == "append" and added["groups"] == [{"name": "投币", "ids": ["1"]}]


def test_groups_distinct_actions_and_rows(client):
    """验证不同操作分别分组、同行同类按钮合并分组、重名歧义澄清，以及截断索引不误判为不存在。"""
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
    # 当 truncated=True 表示页面候选索引不完整时，未命中不能断定不存在，应转为 clarify。
    rows["truncated"] = True
    assert client.post("/analyze", json=rows).json()["status"] == "clarify"


def test_single_target_keeps_a_dynamic_group_but_separates_two_actions(client):
    """验证单目标模式下：两个独立操作会降级为选项澄清，但同一规则的同类多行按钮仍允许作为一组返回。"""
    multi = example("屏蔽点赞和收藏", "点赞（Q）", "投币", "收藏") | {"singleTarget": True}
    response = client.post("/analyze", json=multi).json()
    assert response["status"] == "clarify" and not response["groups"]
    assert [option["id"] for option in response["choices"]] == ["0", "2"]
    rows = example("屏蔽每一行的更多按钮", "待发货", "更多", "更多") | {"singleTarget": True}
    assert client.post("/analyze", json=rows).json()["groups"] == [
        {"name": "更多", "ids": ["1", "2"]}
    ]


def test_single_target_refines_one_existing_pick(client):
    """验证单目标模式已有草稿时重新定位会转为 `replace`，且 `selection.id` 必须属于本轮索引。"""
    data = with_draft("屏蔽投币")
    data["draft"]["targets"].pop()
    data["singleTarget"] = True
    data["selection"] = {
        field: data["elements"][0][field] for field in ("id", "name", "role", "rect")
    }
    response = client.post("/analyze", json=data).json()
    assert response["action"] == "replace"
    assert response["groups"] == [{"name": "投币", "ids": ["1"]}]
    # 引用不属于本轮 elements 的跨文档 selection.id 必须在入参校验阶段返回 422。
    data["selection"]["id"] = "another-document"
    assert client.post("/analyze", json=data).status_code == 422


def test_reference_hint_stays_separate_and_clarifications_never_apply_edits(client):
    """验证 `selection` 与 `reference` 在多模态请求中各自保留，且带 `needsReference` 时所有编辑被彻底丢弃。"""
    data = example("屏蔽这组的前两个卡位", "当前草稿", "旁边的参照") | {"singleTarget": True}
    for key, node in zip(("selection", "reference"), data["elements"], strict=True):
        data[key] = {field: node[field] for field in ("id", "name", "role", "rect")}
    turn = ConfigureInput.model_validate(data)
    metadata = json.loads(configure_parts(turn)[0])
    assert metadata["intent"] == data["intent"]
    assert metadata["selection"] == data["selection"]
    assert metadata["reference"] == data["reference"]

    # 模拟模型同时返回了 groups/mask 和 needsReference=True：防幻觉层必须全部丢弃改动，仅返回 clarify。
    advice = Advice(
        status="found",
        reason="需要页面参照",
        groups=[{"ids": ["1"], "name": "旁边的参照"}],
        needsReference=True,
        mask="blur",
    )
    result = validate_advice(turn, advice, "external")
    assert result.status == "clarify" and result.needsReference and result.question
    assert not result.groups and result.mask is None and result.action is None

    data["reference"]["id"] = "another-document"
    assert client.post("/analyze", json=data).status_code == 422


def test_scope_and_region_are_independent(client):
    """验证生效网址范围（所有视频播放页）与页内区域过滤（排除评论区点赞）可同时独立生效。"""
    data = example("屏蔽所有视频播放页面的点赞按钮，不要影响评论区的点赞。", "点赞", "点赞", "点赞")
    data["elements"][0]["region"] = "首页 / 视频操作栏"
    data["elements"][1]["region"] = "首页 / 评论区"
    data["elements"][2]["region"] = "首页 / 评论区"
    reply = client.post("/analyze", json=data).json()
    assert reply["groups"] == [{"name": "点赞", "ids": ["0"]}]
    assert re.fullmatch(reply["pattern"], "https://www.bilibili.com/video/av321")


def page_sections(intent="屏蔽顶部导航"):
    """构造含页眉、分类标签栏、侧边菜单及其内部同名“登录”按钮的典型页面区域树样例。"""
    data = example(intent, "全站工具", "登录", "分类标签栏", "侧边菜单", "登录")
    data["url"] = "https://catalog.example.org/"
    header, sign_in, tabs, sidebar, other = data["elements"]
    header.update(kind="region", role="banner", rect={"x": 0, "y": 0, "width": 930, "height": 56})
    sign_in.update(parentId="0", region="全站工具")
    tabs.update(kind="region", role="tablist", rect={"x": 140, "y": 56, "width": 790, "height": 40})
    sidebar.update(
        kind="region", role="navigation", rect={"x": 0, "y": 56, "width": 140, "height": 744}
    )
    other.update(parentId="3", region="侧边菜单")
    return data


def test_region_and_child_are_separate_choices(client):
    """验证正常轮次与纠错轮次下，整块区域与区域内子控件都能被精确区分选择。"""

    def choose(intent, node_id):
        data = page_sections(intent)
        for correction in [None, {"reason": "structure", "failedGroups": ["导航区域"]}]:
            response = client.post("/analyze", json=data | {"correction": correction})
            assert response.status_code == 200, response.text
            groups = response.json()["groups"]
            assert [group["ids"] for group in groups] == [[node_id]]

    choose("屏蔽页眉", "0")
    choose("屏蔽顶部导航里的登录按钮", "1")
    choose("屏蔽侧边菜单里的登录", "4")
    choose("屏蔽分类标签栏", "2")
    choose("屏蔽分类栏", "2")


@pytest.mark.parametrize(
    ("intent", "expected"),
    [
        ("屏蔽首页推荐的六个视频，即轮播图右边的六个为一整块去屏蔽掉", "1"),
        ("屏蔽大图左侧的 4 张卡片", "2"),
        ("屏蔽轮播图左边的六个视频", None),
        ("屏蔽轮播图右边的五个视频", None),
        ("屏蔽轮播图右边六个视频的标题", None),
        ("屏蔽轮播图右边的六个视频，排除广告", None),
    ],
)
def test_card_block_uses_one_region_with_the_requested_side_and_count(client, intent, expected):
    """验证轮播图旁组合卡片块必须严格匹配方向与卡片数量，不匹配或含局部/排除要求时绝不误选。"""
    data = example(intent, "轮播图", "左侧大图右边的 6 张卡片", "右侧大图左边的 4 张卡片", "视频")
    data["url"] = "https://catalog.example.org/"
    hero, right, left, video = data["elements"]
    hero.update(kind="region", role="region")
    right.update(kind="region", role="group", context="组合区域 · 大图右侧 · 2 行 × 3 列")
    left.update(kind="region", role="group", context="组合区域 · 大图左侧 · 2 行 × 2 列")
    video.update(role="link", parentId="1")
    reply = client.post("/analyze", json=data).json()
    if expected is None:
        assert reply["status"] in ("absent", "clarify") and not reply["groups"]
    else:
        assert reply["status"] == "found"
        assert [group["ids"] for group in reply["groups"]] == [[expected]]


def test_missing_child_cannot_widen_to_whole_parent_or_sibling(client):
    """验证区域内目标子控件不存在时，绝不能擅自扩大到整块父区域或去选侧栏的同名控件。"""
    for intent in ["屏蔽顶部导航里的打印按钮", "屏蔽顶部导航里的登录"]:
        data = page_sections(intent)
        data["elements"] = [node for node in data["elements"] if node["id"] != "1"]
        reply = client.post("/analyze", json=data).json()
        assert reply["status"] in ("absent", "clarify") and not reply["groups"]


def test_whole_bar_can_use_generic_role_or_name_without_linking_to_specific_sites(client):
    """验证仅有一排通用 `div` 角色顶栏时可直接命中，无需绑定特定网站语义或多余追问。"""
    data = page_sections()
    data["elements"][0].update(
        role="div", name="顶部导航栏", context="顶部 · 3 个控件 · 导航、登录"
    )
    data["elements"][1].update(name="导航")
    del data["elements"][2]
    reply = client.post("/analyze", json=data).json()
    assert [group["ids"] for group in reply["groups"]] == [["0"]]
    assert not reply["choices"]


@pytest.mark.parametrize("role", ["div", "banner"])
def test_top_rows_need_a_choice_then_resolve_against_current_ids(client, role):
    """验证顶部多排导航先澄清并去重嵌套包装，下一轮答复时按最新临时编号（如 `fresh`）重新定位。"""
    data = page_sections()
    data["elements"][0].update(
        role=role, name="顶部导航栏", context="顶部 · 3 个控件 · 返回、搜索、登录"
    )
    data["elements"][2].update(context="顶部 · 分类标签 · 2 个控件 · 全部、推荐")
    data["elements"][3].update(name="导航")
    # 同一排内部的嵌套包装层以及侧边菜单，绝不能变成多余的澄清选项。
    data["elements"].append(data["elements"][0] | {"id": "inner", "parentId": "0"})
    for description, wanted in [("屏蔽顶部第二排", "2"), ("屏蔽搜索框和登录按钮那一排", "0")]:
        explicit = client.post("/analyze", json=data | {"intent": description}).json()
        assert [group["ids"] for group in explicit["groups"]] == [[wanted]]
    reply = client.post("/analyze", json=data).json()
    assert reply["status"] == "clarify" and reply["question"]
    assert not reply["groups"] and "action" not in reply
    assert [item["id"] for item in reply["choices"]] == ["0", "2"]
    assert "搜索" in reply["choices"][0]["label"]
    assert "推荐" in reply["choices"][1]["label"]
    data["history"] = [
        {"role": "user", "content": data["intent"]},
        {"role": "assistant", "content": reply["question"]},
    ]
    # 模拟页面重扫后第二排分配了全新临时编号 "fresh"，验证次轮定位基于最新索引而非旧 ID。
    data["elements"][2]["id"] = "fresh"
    for answer, wanted in [
        ("下面那排", "fresh"),
        ("第二个", "fresh"),
        (reply["choices"][1]["label"], "fresh"),
        ("上面那一排", "0"),
    ]:
        selected = client.post("/analyze", json=data | {"intent": answer}).json()
        assert selected["status"] == "found" and not selected["choices"]
        assert [group["ids"] for group in selected["groups"]] == [[wanted]]
    del data["elements"][2]
    missing = client.post("/analyze", json=data | {"intent": "下面那排"}).json()
    assert not missing["groups"]


def test_clarification_discards_edits_unknown_or_duplicate_choices_and_identifiers():
    """验证澄清收口逻辑：丢弃伴随改动、过滤未知/重复/泄漏内部编号的选项，不足两项时清空选项列表。"""
    config = ConfigureInput.model_validate(page_sections())
    first = {"id": "0", "label": "搜索那排"}
    second = {"id": "2", "label": "分类那排"}

    def validate(items):
        advice = Advice.model_validate(
            {
                "status": "found",
                "action": "append",
                "reason": "选中了第一排",
                "groups": [{"ids": ["0"], "name": "页眉"}],
                "mask": "overlay",
                "pattern": ".*",
                "choices": items,
            }
        )
        result = validate_advice(config, advice, "external")
        assert result.status == "clarify" and result.question
        assert not result.groups and not result.action and not result.pattern and not result.mask
        return [item.model_dump() for item in result.choices]

    assert validate([first, first, second]) == [first, second]
    assert validate([first, second | {"id": "previous"}, second]) == [first, second]
    for bad in [first, second | {"label": "   "}, second | {"label": "2"}, first | {"id": "2"}]:
        assert validate([first, bad]) == []


def test_request_with_invalid_region_graph_is_rejected(client):
    """验证区域父子图存在悬空父引用、自环、指向非 region 节点或双向环路时均被 422 拒绝。"""
    data = page_sections()
    for child, parent in [(1, "missing"), (0, "0"), (4, "1")]:
        nodes = data["elements"].copy()
        nodes[child] = nodes[child] | {"parentId": parent}
        assert client.post("/analyze", json=data | {"elements": nodes}).status_code == 422
    data["elements"][0]["parentId"] = "2"
    data["elements"][2]["parentId"] = "0"
    assert client.post("/analyze", json=data).status_code == 422


def test_correction_is_bounded_and_cannot_change_to_an_unrelated_edit(client):
    """验证纠错载荷有严格长度/枚举上限，且纠错轮次不允许模型趁机把动作改为删除用户已有草稿。"""
    data = page_sections()
    for correction in [
        {"reason": "unverified", "failedGroups": ["A"] * 33},
        {"reason": "structure", "failedGroups": ["B" * 121]},
        {"reason": "unknown", "failedGroups": []},
    ]:
        assert client.post("/analyze", json=data | {"correction": correction}).status_code == 422
    config = ConfigureInput.model_validate(
        with_draft("屏蔽导航") | {"correction": {"reason": "incomplete", "failedGroups": ["导航"]}}
    )
    answer = validate_advice(
        config, Advice(status="update", reason="删除当前目标", action="remove"), "external"
    )
    assert answer.status == "clarify" and not answer.groups and answer.action is None


def test_configure_rejects_bad_input_without_echoing_page_data(client):
    """验证各类非法入参均返回 422，且响应体绝不回显请求中携带的用户意图或敏感页面文本。"""
    evidence = with_draft("do-not-echo")
    bad_inputs = [
        {"history": [{"role": "system", "content": "x"}]},
        {"history": [{"role": "user", "content": "x"}] * 13},
        {"draft": evidence["draft"] | {"activeIndex": 2}},
        {"elements": evidence["elements"] * 2},
        {"elements": [evidence["elements"][0] | {"id": str(i)} for i in range(301)]},
        {"selection": evidence["elements"][0] | {"id": "missing"}},
    ]
    for invalid in bad_inputs:
        response = client.post("/analyze", json=evidence | invalid)
        assert response.status_code == 422
        assert "do-not-echo" not in response.text


def test_advice_cannot_apply_stale_or_ambiguous_mutations():
    """验证 `validate_advice` 拒绝空分组、重复节点引用、越界/重复下标及非法状态动作组合。"""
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
    # 一旦模型附带了追问 question，即便原本是 found + mask 也要安全退化为无改动的 clarify。
    model.question = "需要保留收藏吗？"
    safe = validate_advice(config, model, "external")
    assert safe.status == "clarify" and not safe.groups and safe.mask is None


def test_advice_strategy_validation_and_fixture_triage(client):
    """验证 Advice.strategy 的强类型校验、冗余字段剥离、以及 fixture 模式下的 L3 澄清与锚点策略变形。"""
    config = ConfigureInput.model_validate(with_draft("固定屏蔽第 3 个位置"))
    # 1. position 策略合法通过并剥离无关字段
    pos = validate_advice(
        config,
        Advice(
            status="found",
            reason="按第 3 个位置定位",
            groups=[{"name": "第 3 张卡片", "ids": ["1"]}],
            strategy={"mode": "position", "position": 3, "contains": "应被剥离", "expandToCard": True},
        ),
        "external",
    )
    assert pos.strategy and pos.strategy.mode == "position" and pos.strategy.position == 3
    assert pos.strategy.contains is None and pos.strategy.expandToCard is True

    # 2. condition 策略要求非空关键词，position 策略要求位置正整数
    for bad_strategy in [
        {"mode": "position"},
        {"mode": "condition", "contains": "   "},
    ]:
        with pytest.raises(ValueError):
            validate_advice(
                config,
                Advice(
                    status="found",
                    reason="无效策略",
                    groups=[{"name": "卡片", "ids": ["1"]}],
                    strategy=bad_strategy,
                ),
                "external",
            )

    # 3. clarify 时必须丢弃 strategy，绝不边追问边附带定位指令
    clarified = validate_advice(
        config,
        Advice(
            status="clarify",
            reason="需确认",
            question="想怎么屏蔽？",
            strategy={"mode": "many"},
        ),
        "external",
    )
    assert clarified.status == "clarify" and clarified.strategy is None

    # 4. fixture 模式支持 L3 自动澄清与围绕 selection 的位置/条件策略
    payload = page_sections()
    card = payload["elements"][0]
    auto = client.post(
        "/analyze",
        json=payload
        | {
            "intent": "用户刚点选了当前 selection 区域，但当前结构无法直接唯一确定。请结合截图确认。",
            "selection": {k: card[k] for k in ("id", "name", "role", "rect")},
        },
    ).json()
    assert auto["status"] == "clarify" and auto.get("strategy") is None

    cond = client.post(
        "/analyze",
        json=payload
        | {
            "intent": "只屏蔽带广告标签的卡片",
            "selection": {k: card[k] for k in ("id", "name", "role", "rect")},
        },
    ).json()
    assert cond["status"] == "found"
    assert cond["strategy"] == {
        "mode": "condition",
        "contains": "广告",
        "expandToCard": True,
    }
