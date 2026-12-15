"""Small deterministic demo adapter. It knows no fixture IDs, test labels or expected answers."""

import re
from urllib.parse import urlsplit

from .configure import Advice, ConfigureInput, Element, Group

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


def _select(data: ConfigureInput) -> dict[str, list[Element]]:
    # Separate "select …" from "leave … alone". Match the nearest region
    # only, so a page heading shared by unrelated controls cannot break a tie.
    desired = re.split(r"[，,。；;]\s*(?:保留|不要|排除|不影响|其他)", data.intent, 1)[0]
    choices: dict[str, list[Element]] = {}
    for el in data.elements:
        name = _label(el.name)
        if not name or name not in desired or name.isdecimal():
            continue
        choices.setdefault(name, []).append(el)
    if len(choices) > 1:
        choices.pop("全部", None)
    for name, matches in choices.items():
        if len(matches) < 2:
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
            status="absent", reason="本地模拟没有找到相符的控件，请用页面上的名称描述或直接点选。"
        )

    groups = []
    multiple = re.search(r"每一?行|整列|所有按钮|全部按钮", query) or (
        not pattern and re.search(r"所有|全部|每个", query)
    )
    for name, matches in choices.items():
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
