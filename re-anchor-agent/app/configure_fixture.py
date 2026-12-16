"""Small deterministic demo adapter. It knows no fixture IDs, test labels or expected answers."""

import re
from urllib.parse import urlsplit

from .configure import Advice, Choice, ConfigureInput, Element, Group

MASKS = {"透明": "transparent", "模糊": "blur", "遮罩": "overlay"}


def _label(name: str) -> str:
    # Strip control shortcuts, e.g. “点赞（Q）”, without changing the actual element.
    name = re.sub(r"^(?:定位|屏蔽)?[「“]?", "", name.strip()).rstrip("」”")
    return re.split(r"[（(]|\s+\d", name, 1)[0].strip()


def _page_pattern(data: ConfigureInput) -> str | None:
    url = urlsplit(data.url)
    if re.search(r"仅当前页|只在当前|只在这个|仅此页", data.intent):
        return "^" + re.escape(data.url) + "$"
    if not re.search(r"所有|全部|每个|分\s*[Pp]", data.intent):
        return None
    if url.path.startswith("/video/") and re.search(r"视频|播放|分\s*[Pp]", data.intent):
        origin = re.escape(f"{url.scheme}://{url.netloc}")
        return "^" + origin + r"/video/(?:BV[A-Za-z0-9]+|av[0-9]+)/?(?:[?#].*)?$"
    return None


def _mentioned_targets(data: ConfigureInput) -> list[int]:
    if not data.draft:
        return []
    if re.search(r"(全部|所有|每个)目标", data.intent):
        return list(range(len(data.draft.targets)))
    return [
        i
        for i, t in enumerate(data.draft.targets)
        if _label(t.name) and _label(t.name) in data.intent
    ]


def _top_rows(regions: list[Element]) -> list[Element]:
    # A wrapper around a row and its contents are a single option.
    rows: list[Element] = []
    for e in sorted(regions, key=lambda item: (item.rect.y, -item.rect.width)):
        box = e.rect
        if not box.height or box.width < 3 * box.height or not -box.height / 2 <= box.y <= 140:
            continue
        if e.role not in {"banner", "header", "navigation", "nav", "menubar", "tablist"} and (
            not e.context.startswith("顶部") or e.role in {"search", "toolbar"}
        ):
            continue
        if rows and box.y < rows[-1].rect.y + rows[-1].rect.height / 2:
            continue
        rows.append(e)
    return rows


def _row_label(row: Element, number: int) -> str:
    context = row.context.rsplit(" · ", 1)[-1]
    samples = "、".join(context.split("、")[:3])
    if "、" in samples:
        return samples[:60] + ("等分类那一排" if row.role == "tablist" else "那一排")
    name = row.name if row.name and row.name not in ("div", "ol", "ul") else ""
    return f"第{number}排 {name[:50]}".strip()


def _specified_row(data: ConfigureInput, areas: list[Element], desired: str) -> Element | None:
    previous = data.history[-1] if data.history else None
    answering = previous and previous.role == "assistant" and "排" in previous.content
    if not answering and not re.search(r"顶[部端].*排|那一?排", desired):
        return None
    rows = _top_rows(areas)
    if answering and len(rows) == 2 and (side := re.search(r"([上下])面?那一?排", desired)):
        return rows[0] if side[1] == "上" else rows[1]
    if ordinal := re.search(r"第([123一二三])[排个]", desired):
        index = {"一": 0, "二": 1, "三": 2, "1": 0, "2": 1, "3": 2}[ordinal[1]]
        return rows[index] if index < len(rows) else None
    if "排" in desired:
        matches = [
            row
            for row in rows
            if any(
                len(word) >= 2 and word in desired
                for word in row.context.rsplit(" · ", 1)[-1].split("、")
            )
        ]
        if len(matches) == 1:
            return matches[0]
    return None


def _regions(regions: list[Element], desired: str) -> dict[str, list[Element]]:
    category = re.search(r"分类(?:标签|导航)?栏", desired)
    if category:
        matches = [e for e in regions if e.role == "tablist" or "分类" in e.name]
        return {category.group(): matches} if matches else {}
    header = re.search(r"(?:顶部|顶端)的?导航栏?|顶栏|页眉", desired)
    if header:
        rows = _top_rows(regions)
        if header.group() == "页眉":
            rows = [e for e in rows if e.role in {"banner", "header"}]
        return {header.group(): rows} if rows else {}

    names: dict[str, list[Element]] = {}
    for region in regions:
        name = _label(region.name)
        if len(name) >= 4 and name not in desired:
            name = name.removesuffix("栏")
        if name and name in desired:
            names.setdefault(name, []).append(region)
    return names


def _card_block(areas: list[Element], intent: str) -> dict[str, list[Element]] | None:
    text = re.sub(r"\s+", "", intent)
    side = re.search(r"(?:轮播图?|大图)的?([左右])[侧边面方]", text)
    if not side or not re.search(r"卡片|视频|整块", text):
        return None
    # A missing group must not fall through to matching the reference image or one link.
    if re.search(r"第|标题|按钮|链接|封面|排除|除外|不要|不含|保留", text):
        return {}
    amounts = re.findall(r"(\d+|[一二两三四五六七八九十]+)[个张条部]", text)
    numbers = {word: i for i, word in enumerate("零一二三四五六七八九十")}
    counts = {int(n) if n.isdecimal() else numbers.get(n.replace("两", "二")) for n in amounts}
    matches = []
    for area in areas:
        if area.role != "group" or not area.context.startswith("组合区域"):
            continue
        layout = re.search(r"([左右])侧\s*·\s*(\d+)\s*行\s*×\s*(\d+)\s*列", area.context)
        if layout and layout[1] == side[1] and counts == {int(layout[2]) * int(layout[3])}:
            matches.append(area)
    return {matches[0].name: matches} if matches else {}


def _select(data: ConfigureInput) -> dict[str, list[Element]]:
    # Separate "select …" from "leave … alone". Match the nearest region
    # only, so a page heading shared by unrelated controls cannot break a tie.
    desired = re.split(r"[，,。；;]\s*(?:保留|不要|排除|不影响|其他)", data.intent, 1)[0]
    areas = [e for e in data.elements if e.kind == "region"]
    block = _card_block(areas, data.intent)
    if block is not None:
        return block
    if row := _specified_row(data, areas, desired):
        return {row.name or "选中的一排": [row]}
    regions = _regions(areas, desired)
    parents = {e.id: e.parentId for e in data.elements}
    area_ids = {e.id for matches in regions.values() for e in matches}
    # A requested region may qualify a smaller target. Never substitute the
    # region or a same-name sibling when the requested child is unavailable.
    subject = desired
    needs_child = False
    for label in regions:
        subject = subject.replace(label, "")
        needs_child |= bool(re.search(re.escape(label) + r"(?:里|内|中|的|下)", desired))

    def inside_requested_area(el: Element) -> bool:
        parent = el.parentId
        while parent:
            if parent in area_ids:
                return True
            parent = parents[parent]
        return False

    choices: dict[str, list[Element]] = {}
    for el in data.elements:
        name = _label(el.name)
        if el.kind == "region" or not name or name not in subject or name.isdecimal():
            continue
        if needs_child and not inside_requested_area(el):
            continue
        choices.setdefault(name, []).append(el)
    if not choices:
        return {} if needs_child else regions
    if len(choices) > 1:
        choices.pop("全部", None)
    for name, matches in choices.items():
        if len(matches) < 2:
            continue
        nested = [el for el in matches if inside_requested_area(el)]
        if nested:
            choices[name] = nested
            continue
        same_area = [
            el for el in matches if (label := el.region.split(" / ")[-1]) and label[:2] in desired
        ]
        if same_area:
            choices[name] = same_area
    return choices


def configure_fixture(data: ConfigureInput) -> Advice:
    query = data.intent
    pattern = _page_pattern(data)
    mask = next((value for text, value in MASKS.items() if text in query), None)
    selected = _mentioned_targets(data)
    has_targets = bool(data.draft and data.draft.targets)
    if has_targets and re.search(r"移除|去掉|删除目标", query):
        return Advice(
            status="update", action="remove", indices=selected, reason="从草稿移除指定目标。"
        )

    choices = _select(data)
    change_object = re.search(r"追加|新增|加上|再加|换成|替换", query)
    if has_targets and not change_object and (pattern or mask) and (selected or not choices):
        changes = []
        if pattern:
            changes.append("生效网址")
        if mask:
            changes.append("指定目标的屏蔽方式")
        return Advice(
            status="update",
            action="update",
            indices=selected,
            pattern=pattern,
            mask=mask,
            reason="已调整" + "和".join(changes) + "，原有元素指纹保持不变。",
        )
    if not choices:
        if data.truncated:
            return Advice(
                status="clarify", reason="当前页面索引不完整。", question="可以直接点选目标吗？"
            )
        return Advice(
            status="absent",
            reason="本地模拟没有找到相符的区域或控件，请用页面上的名称描述或直接点选。",
        )

    groups = []
    multiple = re.search(r"每一?行|整列|所有按钮|全部按钮", query) or (
        not pattern and re.search(r"所有|全部|每个", query)
    )
    for name, matches in choices.items():
        if (
            2 <= len(matches) <= 3
            and matches == _top_rows(matches)
            and all(e.kind == "region" for e in matches)
        ):
            return Advice(
                status="clarify",
                reason="顶部有多排符合描述的内容。",
                question="你想屏蔽顶部的哪一排？",
                choices=[Choice(id=e.id, label=_row_label(e, i)) for i, e in enumerate(matches, 1)],
            )
        if len(matches) > 1 and not multiple:
            return Advice(
                status="clarify",
                reason=f"当前有多个「{name}」。",
                question="想选哪个区域，还是整列？",
            )
        groups.append(Group(name=name, ids=[e.id for e in matches]))

    replace = has_targets and re.search(r"换成|替换", query)
    return Advice(
        status="found",
        action="replace" if replace else "append",
        indices=selected if replace else [],
        groups=groups,
        mask=mask,
        pattern=pattern,
        reason="本地模拟按名称匹配了" + "、".join(choices) + "，请核对高亮和生效网址。",
    )
