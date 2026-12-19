"""本地确定性模拟配置适配器（Fixture 推理引擎）。

定位与用途：
当环境变量 `RA_MODEL_MODE=fixture` 时，`/analyze` 不访问任何外部大模型，而是走本模块的纯本地规则引擎。
它完全不硬编码测试用例编号或预设答案，而是基于通用的中文意图解析、页面区域层级与几何布局启发式规则
产出与真实模型同构的 `Advice`，并同样经过 `validate_advice()` 校验。

这使得前端扩展、桌面端、Java 后端以及 CI 自动化测试可以在“无外网、无 API Key、零费用、100% 确定性”
的条件下完整跑通整条屏蔽配置交互链路。

上下游关系：
- 上游：`app.api.routes.configure()` 在 `config.mode == "fixture"` 时调用 `configure_fixture()`。
- 下游：`app.schemas.configure`（读取 `ConfigureInput`，构造 `Advice`/`Group`/`Choice`）。
"""

import re
from urllib.parse import urlsplit

from app.schemas.configure import Advice, Choice, ConfigureInput, Element, Group, Strategy

# 用户自然语言中的屏蔽视觉样式关键词到协议枚举值的映射表。
MASKS = {"透明": "transparent", "模糊": "blur", "遮罩": "overlay"}


def _label(name: str) -> str:
    """清洗控件名称中的动作前缀、引号与快捷键/数字后缀，提取核心展示词。

    例如：将 `"点赞（Q）"` 或 `"屏蔽「收藏」 12"` 归一化为 `"点赞"` / `"收藏"`，
    仅用于与用户意图做文本匹配，绝不修改原始元素对象。
    """
    # 剥离控件快捷键（如“点赞（Q）”）或尾部计数，同时保留元素原始数据不变。
    name = re.sub(r"^(?:定位|屏蔽)?[「“]?", "", name.strip()).rstrip("」”")
    return re.split(r"[（(]|\s+\d", name, 1)[0].strip()


def _page_pattern(data: ConfigureInput) -> str | None:
    """根据用户意图推断规则生效的完整 URL 正则表达式（未明确提及范围时返回 None）。

    支持两类典型场景：
    1. 明确限定“仅当前页/只在这个”：转义当前完整 URL 并加首尾锚点 `^...$`；
    2. 明确要求“所有/全部/分 P 视频播放页”且当前处于 `/video/` 路径：生成兼容 BV 号与 av 号、
       允许可选尾斜杠及查询/锚点参数的跨视频页正则（同时严格锚定协议与域名，防止域名后缀越权匹配）。
    """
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
    """提取用户本轮意图中点名提到的草稿目标下标（0-based）。

    若用户说“全部/所有/每个目标”，返回全部下标；否则按清洗后的目标名称子串匹配。
    """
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
    """从区域列表中识别位于视口顶部、呈横向条状分布的导航/分类栏，并去重嵌套包装容器。

    几何与语义筛选规则：
    - 宽高比至少 3:1（横向长条），且纵向位置在视口顶部 140px 范围内；
    - 角色属于常见顶栏角色（banner/header/navigation/nav/menubar/tablist），或 context 以“顶部”开头
      （排除局部 search/toolbar）；
    - 按 `y` 从上到下、同高度时宽度从大到小排序，若当前元素与上一排纵向重叠超过半高，
      视为同一排的内部嵌套包装节点并跳过，避免把同一栏拆成两个误导选项。
    """
    # 同一排的外层容器及其内部包装应合并为单个候选项。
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
    """为顶部多排澄清选项生成面向用户的简短可见特征文案（不含节点 ID 或 HTML 标签名）。"""
    context = row.context.rsplit(" · ", 1)[-1]
    samples = "、".join(context.split("、")[:3])
    if "、" in samples:
        return samples[:60] + ("等分类那一排" if row.role == "tablist" else "那一排")
    name = row.name if row.name and row.name not in ("div", "ol", "ul") else ""
    return f"第{number}排 {name[:50]}".strip()


def _specified_row(data: ConfigureInput, areas: list[Element], desired: str) -> Element | None:
    """结合近期对话历史与本轮指代词（如“下面那排”“顶部第二排”或可见关键词），定位具体顶部横栏。"""
    previous = data.history[-1] if data.history else None
    answering = previous and previous.role == "assistant" and "排" in previous.content
    if not answering and not re.search(r"顶[部端].*排|那一?排", desired):
        return None
    rows = _top_rows(areas)
    # 承接上一轮追问“哪一排”时的上下相对指代（仅当恰好两排时无歧义）。
    if answering and len(rows) == 2 and (side := re.search(r"([上下])面?那一?排", desired)):
        return rows[0] if side[1] == "上" else rows[1]
    # 明确按序数词指定“第 1/2/3 排”。
    if ordinal := re.search(r"第([123一二三])[排个]", desired):
        index = {"一": 0, "二": 1, "三": 2, "1": 0, "2": 1, "3": 2}[ordinal[1]]
        return rows[index] if index < len(rows) else None
    # 按排内可见特征词（例如“搜索框和登录按钮那一排”）做唯一命中匹配。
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
    """根据意图关键词匹配整块页面区域（分类栏、顶部导航/页眉，或按区域名称直配）。"""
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
    """识别“轮播图/大图左右侧的 N 张卡片整块”类组合区域意图。

    返回值约定：
    - 返回 `None`：意图不属于此类卡片块描述，交由后续常规逻辑继续匹配；
    - 返回 `{}`：意图明确要求此类整块卡片，但当前候选里没有方向、数量严格吻合的组合区域，
      或夹带了局部子元素/排除条件（如“只屏蔽标题”“排除广告”），此时必须阻断回退，
      防止错误退化为选中参考轮播图本身或单个视频链接。
    """
    text = re.sub(r"\s+", "", intent)
    side = re.search(r"(?:轮播图?|大图)的?([左右])[侧边面方]", text)
    if not side or not re.search(r"卡片|视频|整块", text):
        return None
    # 若存在局部限定或排除条件，或最终未找到匹配块，绝不回退去匹配大图参照或单个链接。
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
    """从本轮 `elements` 中筛选与用户正面意图匹配的元素/区域候选集合。

    匹配策略要点：
    1. 先按“保留/不要/排除/不影响”切分意图，只对前段“要屏蔽什么”做匹配，避免把排除区误当目标；
    2. 优先匹配特殊布局块（轮播图旁卡片整块）与明确指定的顶部横排；
    3. 正确区分“要整块区域”与“要某区域里的某个子控件”（`needs_child`）：当用户说
       “顶部导航里的登录按钮”但该子按钮不存在时，返回空而非偷偷扩大为屏蔽整个顶部导航栏或去选侧边栏的同名按钮；
    4. 重名控件消歧：优先保留落在指定区域内的子控件，其次按所属 `region` 末级标签匹配。
    """
    # 分离“要选什么”与“保留/排除什么”；仅基于最近区域匹配，避免页面公共标题误判。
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

    # 如果意图用区域名修饰内部子项（如“顶部导航里的登录”），则缺失该子项时绝不能扩大到整栏或同名兄弟项。
    subject = desired
    needs_child = False
    for label in regions:
        subject = subject.replace(label, "")
        needs_child |= bool(re.search(re.escape(label) + r"(?:里|内|中|的|下)", desired))

    def inside_requested_area(el: Element) -> bool:
        """沿 `parentId` 链向上检查元素是否位于用户点名的目标区域内。"""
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
    # 若同时匹配到了具体按钮名与泛词“全部”（如“屏蔽全部点赞”），剔除泛词避免多余分组。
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
    """本地确定性模拟配置入口：根据本轮 `ConfigureInput` 生成 `Advice`。

    决策顺序（与真实大模型 Prompt 规范保持一致）：
    1. 草稿删除：已有草稿且意图包含“移除/去掉/删除目标” -> `status="update", action="remove"`；
    2. 纯属性修改：已有草稿、无新增/替换意图、仅改 URL 范围或屏蔽样式 -> `status="update", action="update"`（不动元素指纹）；
    3. 未匹配到候选：若 `truncated=True` 索引不完整则 `clarify`，否则 `absent`；
    4. 顶部多排或重名歧义：若未显式要求批量（如“每一行/所有按钮”），返回 `clarify`（顶部 2~3 排附带可见 `choices`）；
    5. 明确命中：返回 `status="found"`，按意图决定 `replace` 或 `append`。

    Args:
        data: 本轮配置请求输入证据。

    Returns:
        结构化 `Advice`（调用方随后会统一交给 `validate_advice` 做防幻觉终审）。
    """
    query = data.intent
    pattern = _page_pattern(data)
    mask = next((value for text, value in MASKS.items() if text in query), None)
    selected = _mentioned_targets(data)
    has_targets = bool(data.draft and data.draft.targets)

    # 0. 自动接管无法唯一定位的点选区域（L3 澄清）：结合 selection 给出明确追问，绝不静默改动草稿。
    if data.selection and "无法直接唯一确定" in query:
        label = _label(data.selection.name) or "所选区域"
        return Advice(
            status="clarify",
            reason=f"点选的「{label}」存在多种理解，需要先确认屏蔽方式。",
            question=f"你点中了「{label}」，想按固定位置屏蔽、只屏蔽这一条，还是按条件/同类批量屏蔽？",
        )

    # 0b. 围绕当前点选锚点执行结构化策略变形（供离线测试与无外网场景复用；跳过大图旁固定布局块）。
    if data.selection and data.selection.id and not re.search(r"轮播图?|大图", query):
        anchor = next((e for e in data.elements if e.id == data.selection.id), None)
        if anchor:
            expand = bool(re.search(r"整(?:张|个)?(?:视频|推荐)?卡(?:片)?|扩大", query))
            if pos := re.search(r"第\s*(\d+|[一二两三四五六七八九十]+)\s*(?:个|张|条|项)", query):
                raw_n = pos[1]
                nums = {word: i for i, word in enumerate("零一二三四五六七八九十")}
                position = int(raw_n) if raw_n.isdecimal() else nums.get(raw_n.replace("两", "二"))
                if position and position >= 1:
                    return Advice(
                        status="found",
                        action="replace" if has_targets else "append",
                        groups=[Group(name=f"第 {position} 个位置", ids=[anchor.id])],
                        strategy=Strategy(mode="position", position=position, expandToCard=expand or None),
                        reason=f"已按固定第 {position} 个位置定位。",
                    )
            if cond := re.search(r"(?:包含|含有|带(?:有)?|属于)[「“\"']?([^」”\"'，。；\s]{1,24})[」”\"']?", query):
                keyword = re.sub(r"(?:标签|角标|字样)?的?(?:卡片|内容|项)?$", "", cond[1]).strip()
                if keyword:
                    return Advice(
                        status="found",
                        action="replace" if has_targets else "append",
                        groups=[Group(name=f"含「{keyword}」的卡片", ids=[anchor.id])],
                        strategy=Strategy(mode="condition", contains=keyword, expandToCard=expand or True),
                        reason=f"已按包含「{keyword}」筛选同类卡片。",
                    )
            if expand and re.search(r"所有|全部|同类", query):
                return Advice(
                    status="found",
                    action="replace" if has_targets else "append",
                    groups=[Group(name="全部同类卡片", ids=[anchor.id])],
                    strategy=Strategy(mode="many", expandToCard=True),
                    reason="已扩展为同类全部卡片。",
                )
            if expand:
                return Advice(
                    status="found",
                    action="replace" if has_targets else "append",
                    groups=[Group(name="整张卡片", ids=[anchor.id])],
                    strategy=Strategy(mode="specific", expandToCard=True),
                    reason="已扩展到当前所属整张卡片。",
                )

    # 1. 移除草稿中的指定目标。
    if has_targets and re.search(r"移除|去掉|删除目标", query):
        return Advice(
            status="update", action="remove", indices=selected, reason="从草稿移除指定目标。"
        )

    # 2. 仅调整生效网址或屏蔽样式，保留现有元素指纹不重选。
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

    # 3. 找不到相符元素：索引被截断时不能断定不存在，转澄清；否则返回 absent。
    if not choices:
        if data.truncated:
            return Advice(
                status="clarify", reason="当前页面索引不完整。", question="可以直接点选目标吗？"
            )
        return Advice(
            status="absent",
            reason="本地模拟没有找到相符的区域或控件，请用页面上的名称描述或直接点选。",
        )

    # 4. 组装目标分组；若命中多排顶栏或重名控件且未声明批量选择，则先向用户澄清。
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

    # 5. 返回命中的目标分组建议（新增 append 或替换 replace）。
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
