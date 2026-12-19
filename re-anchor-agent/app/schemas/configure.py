"""屏蔽配置单轮对话的数据契约与防幻觉校验模块。

架构背景（为什么这样设计）：
在前端开发中，你可能会想到让大模型直接输出 CSS 选择器或 XPath 来定位网页元素；但在生产级 Agent
架构里，**绝不能信任模型自由编造选择器**，原因有三：
1. 幻觉与脆弱性：模型看不到完整 DOM，极易编造不存在的 class/属性或写出随页面微调即失效的路径；
2. 跨轮漂移：网页随时可能重渲染，历史轮次里的元素编号或旧 DOM 结构在当前帧可能已经失效；
3. 安全边界：本服务是无状态推理端，只产出“可撤销的草稿建议”，绝不直接执行 DOM 操作。

因此本系统采用 **“有界临时元素索引 + 事后确定性防幻觉校验”** 方案：
- 浏览器扩展先将当前页面提炼为最多 300 个候选节点（`elements`），每个节点分配仅限本轮有效的
  临时编号（例如 `e1`/`e2` 或短 ID）；
- 大模型只能在本轮 `elements` 里“挑编号”并按意图分组，禁止编造选择器或复用历史编号；
- 收到模型输出的 `Advice` 后，必须经过本模块的 `validate_advice()` 做确定性代码校验（核对 ID 归属、
  去重、澄清期丢弃改动、单目标收口等），校验通过才包装为 `ConfigureResult` 返回给 Java 与浏览器，
  最后由浏览器扩展基于真实 DOM 节点本地编译稳定的元素指纹（fingerprint）。

上下游关系：
- 上游：`app.api.routes`（FastAPI 使用 `ConfigureInput` 自动做反序列化与入参校验，使用 `ConfigureResult`
  做响应序列化与 OpenAPI 导出）。
- 协作：`app.services.provider`（使用 `Advice` 作为 Pydantic-AI `NativeOutput` 的严格 JSON Schema 约束）、
  `app.services.fixture`（离线模拟引擎同样产出 `Advice` 并走同一套 `validate_advice` 防线）。
"""

from base64 import b64decode
from typing import Annotated, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

# 支持的网页屏蔽视觉样式：遮罩、模糊、透明隐藏。
Mask = Literal["overlay", "blur", "transparent"]

# 本轮临时节点编号类型（非空、最长 48 字符，如 "e1"、"e2" 或短序号）。
# 该编号只在当前这一次 HTTP 请求的 elements 快照中有效，跨请求立刻作废。
NodeId = Annotated[str, Field(min_length=1, max_length=48)]

# 硬上限：单份草稿最多包含 32 个屏蔽目标组；单轮发给模型的候选元素最多 300 个，防止上下文爆炸。
MAX_TARGETS = 32
MAX_ELEMENTS = 300


class Snapshot(BaseModel):
    """页面视觉快照载荷，仅承载可选的本地视口截图 Data URL。"""

    # 形如 "data:image/jpeg;base64,..." 或 "data:image/png;base64,..."；无截图时为 None。
    viewport: str | None = None

    @field_validator("viewport")
    @classmethod
    def local_image(cls, value: str | None) -> str | None:
        """严格校验视口截图必须是合法的本地 JPEG/PNG Base64 数据。

        安全用意（防 SSRF 与伪造载荷）：
        - 拒绝 http(s):// 等远程图片链接，Agent 绝不会替客户端去拉取外部 URL；
        - Base64 解码后检查文件头魔数（JPEG 为 `FF D8 FF`，PNG 为 `89 50 4E 47 0D 0A 1A 0A`），
          在发往大模型前就把损坏或伪造的图片拦截在 422 INVALID_INPUT 阶段。
        """
        if value is None:
            return None
        header, _, data = value.partition(",")
        if header not in ("data:image/jpeg;base64", "data:image/png;base64"):
            raise ValueError("only local images")
        raw = b64decode(data, validate=True)
        # 核对真实二进制魔数，防止伪装成 JPEG/PNG 的非图片数据穿透到上游模型接口。
        if not raw.startswith(b"\xff\xd8\xff" if "jpeg" in header else b"\x89PNG\r\n\x1a\n"):
            raise ValueError("invalid image")
        return value


class Rect(BaseModel):
    """元素相对于当前浏览器视口左上角的矩形几何信息（单位：CSS 像素）。"""

    x: int  # 左边界 X 坐标（允许为负，表示部分滚出视口左侧）
    y: int  # 上边界 Y 坐标（允许为负，表示部分滚出视口上方）
    width: int = Field(ge=0)  # 元素宽度，不可为负
    height: int = Field(ge=0)  # 元素高度，不可为负


class Element(BaseModel):
    """本轮页面快照中的单个候选元素或整块区域描述。

    浏览器扩展将真实 DOM 清洗为轻量结构化对象后传入：模型只看得到这些受控字段，
    看不到原始 HTML/class/data 属性，从源头上杜绝模型编造脆弱的 CSS 选择器。
    """

    id: NodeId  # 本轮唯一临时编号（如 e1/e2...），供模型在 groups/choices 中回指
    kind: Literal["region"] | None = None  # 为 "region" 时表示整块容器/布局组合区域，None 表示具体控件
    parentId: NodeId | None = None  # 可选的上级区域编号，用于表达“按钮位于某工具栏内”的层级树
    role: str = Field(max_length=32)  # ARIA/语义角色（如 button、link、banner、tablist、group）
    name: str = Field(max_length=180)  # 可见名称或无障碍标签（如 "点赞（Q）"、"顶部导航栏"）
    region: str = Field(max_length=100)  # 所属页面区域路径摘要（如 "首页 / 视频操作栏"）
    context: str = Field(max_length=180)  # 同行或邻近特征文字（如 "组合区域 · 大图右侧 · 2 行 × 3 列"）
    rect: Rect  # 视口坐标与尺寸，用于与视口截图互证位置关系


class SelectionHint(BaseModel):
    """用户在页面上点选的参照或当前选中对象线索。"""

    id: NodeId | None = None  # 若点选节点落在本轮 elements 中则带其临时编号，否则为 None（仅用 rect 作视觉参照）
    name: str = Field(max_length=180)  # 节点可见名称
    role: str = Field(max_length=32)  # 节点语义角色
    rect: Rect  # 节点在当前视口中的位置矩形


class DraftTarget(BaseModel):
    """当前草稿中已存在的一条屏蔽目标项（手动点选与 AI 对话共用）。"""

    name: str = Field(max_length=160)  # 便于用户阅读的目标名称
    mask: Mask  # 当前生效的屏蔽样式
    fingerprint: dict  # 由浏览器端生成并维护的稳定定位指纹，Agent 仅只读理解，绝不修改或伪造


class Draft(BaseModel):
    """客户端正在编辑的最新屏蔽规则草稿，作为本轮对话修改的唯一基准（SSOT）。"""

    pattern: str = Field(max_length=4096)  # 规则生效的完整 URL 正则表达式
    targets: list[DraftTarget] = Field(max_length=MAX_TARGETS)  # 草稿内已配置的屏蔽目标列表
    activeIndex: int  # 当前聚焦的目标下标（有目标时须在合法下标范围内；空草稿时为 -1 或 0）

    @model_validator(mode="after")
    def selected(self):
        """校验 `activeIndex` 与 `targets` 长度的一致性，防止越界指向不存在的目标。"""
        if self.targets:
            if not 0 <= self.activeIndex < len(self.targets):
                raise ValueError("no active target")
        elif self.activeIndex not in (-1, 0):
            raise ValueError("empty draft")
        return self


class Message(BaseModel):
    """近期对话历史中的单条消息，仅允许 `user` 与 `assistant` 角色以防提示词注入。"""

    # 刻意禁止客户端传入 "system" 角色，防止外部伪造系统指令覆盖 Agent Prompt。
    role: Literal["user", "assistant"]
    content: str = Field(max_length=4096)  # 历史对话纯文本内容


class Correction(BaseModel):
    """上一轮建议在浏览器端校验失败后的有界纠错说明（不包含任何历史节点编号）。"""

    # 失败原因分类：
    # - unverified：浏览器无法准确复现高亮目标；
    # - stale：页面重渲染导致旧节点失效；
    # - structure：选中的整块区域与子项层级不符；
    # - incomplete：漏选了用户要求的部分目标。
    reason: Literal["unverified", "stale", "structure", "incomplete"]
    # 上一轮未通过校验的目标组名称列表（仅用于告知模型重点重查，不含旧 NodeId）。
    failedGroups: list[Annotated[str, Field(min_length=1, max_length=120)]] = Field(
        max_length=MAX_TARGETS
    )


class ConfigureInput(BaseModel):
    """`POST /analyze` 的完整入参模型，封装单轮屏蔽配置所需的全部页面证据与对话上下文。"""

    operation: Literal["configure"]  # 固定操作标识，拒绝已废弃或非配置类操作穿透到模型
    intent: str = Field(min_length=1, max_length=4096)  # 用户本轮自然语言需求描述
    url: str = Field(max_length=8192, pattern="^https?://")  # 当前页面完整 URL（仅允许 http/https）
    snapshot: Snapshot  # 可选的本地视口截图
    elements: list[Element] = Field(max_length=MAX_ELEMENTS)  # 本轮有界候选元素/区域索引表（最多 300 项）
    draft: Draft | None = None  # 当前可编辑草稿，首次配置时为 None
    history: list[Message] = Field(default_factory=list, max_length=12)  # 近期对话上下文（最多 12 条，用于解析指代）
    correction: Correction | None = None  # 可选的纠错重查上下文（仅在上一轮落地验证失败时携带）
    truncated: bool = False  # 标记浏览器索引是否因超出上限被截断（为 True 时模型不可武断声称元素不存在）
    singleTarget: bool = False  # 单目标采集模式开关：开启后每轮只允许收敛为单一目标规则
    selection: SelectionHint | None = None  # 当前草稿选中对象在当前文档中的位置线索
    reference: SelectionHint | None = None  # 用户为消歧单独点选的页面参照线索（与 selection 独立）

    @model_validator(mode="after")
    def validate_evidence(self):
        """在调用模型前校验本轮输入证据的自洽性，任何不合法引用一律 422 拦截。

        校验规则：
        1. `intent` 不能是纯空白，且 `elements` 中所有临时 `id` 必须全局唯一；
        2. 单目标模式（`singleTarget=True`）下，草稿里已有目标数不能超过 1；
        3. 若 `selection.id` 或 `reference.id` 非空，必须真实存在于本轮 `elements` 中；
        4. `parentId` 构成的区域层级图必须合法：父节点必须存在、其 `kind` 必须为 `"region"`，
           且整张图不能出现自环或环路（允许子节点在数组中排在父节点之前）。
        """
        by_id = {element.id: element for element in self.elements}
        if not self.intent.strip() or len(by_id) != len(self.elements):
            raise ValueError("ambiguous evidence")
        if self.singleTarget and self.draft and len(self.draft.targets) > 1:
            raise ValueError("too many targets for one round")
        if self.selection and self.selection.id and self.selection.id not in by_id:
            raise ValueError("invalid selection reference")
        if self.reference and self.reference.id and self.reference.id not in by_id:
            raise ValueError("invalid reference sample")

        # 校验区域父子引用图（DAG 无环检测）：候选列表里父区域可能出现在后代节点之后，
        # 因此逐节点沿 parentId 向上追溯，用 path 检测环路、用 checked 缓存已验证的安全子链。
        checked: set[str] = set()
        for node in self.elements:
            path: set[str] = set()
            while node.parentId and node.id not in checked:
                parent = by_id.get(node.parentId)
                if not parent or parent.kind != "region" or node.id in path:
                    raise ValueError("invalid region hierarchy")
                path.add(node.id)
                node = parent
            checked.update(path)
        return self


class Group(BaseModel):
    """单个屏蔽目标分组：包含面向用户的分组名称和本轮候选节点编号列表。"""

    name: str = Field(min_length=1, max_length=160)  # 面向用户展示的目标名称（如 "点赞"、"右侧推荐卡片"）
    ids: list[NodeId] = Field(min_length=1, max_length=MAX_ELEMENTS)  # 本轮 elements 中对应的临时节点编号集合


class Choice(BaseModel):
    """澄清阶段提供给用户二选一/三选一的可见候选项。"""

    id: NodeId  # 对应本轮 elements 中的真实临时编号（前端点击选项后可据此定位高亮预览）
    label: str = Field(min_length=1, max_length=80)  # 面向用户的简短可见特征描述，不含内部编号或技术术语


class Strategy(BaseModel):
    """围绕当前点选锚点或同类重复元素生成定位规则的结构化策略。

    仅在用户明确要求按位置、前 N 项、同类全部、按文字/角标/作者条件筛选，
    或扩大到所属整张卡片时填写；普通单一控件或无需上述变形时保持为 None。
    """

    mode: Literal["specific", "position", "many", "condition"]
    position: int | None = Field(default=None, ge=1, le=1_000_000)
    take: int | None = Field(default=None, ge=1, le=32)
    contains: str | None = Field(default=None, max_length=120)
    expandToCard: bool | None = None


class Advice(BaseModel):
    """大模型或本地模拟引擎产出的单轮原始结构化建议。

    注意：该模型会被 Pydantic-AI 编译为严格 JSON Schema（`NativeOutput(Advice, strict=True)`）
    传给上游模型作为受限解码约束，因此字段命名与类型直接决定模型输出格式。
    """

    # 决策状态：found（找到新目标）、absent（页面不存在该目标）、clarify（存在歧义需追问）、update（仅改草稿属性）
    status: Literal["found", "absent", "clarify", "update"]
    reason: str = Field(min_length=1, max_length=4096)  # 面向用户的简明中文说明
    question: str | None = None  # status=clarify 时向用户提出的单个可回答问题
    needsReference: bool | None = None  # 是否建议用户在页面上点选一个参照控件以消除歧义
    choices: list[Choice] = Field(default_factory=list, max_length=3)  # 澄清时的 2~3 个真实可选项
    groups: list[Group] = Field(default_factory=list, max_length=MAX_TARGETS)  # status=found 时匹配到的目标分组
    # 草稿变更动作：found 对应 append/replace；update 对应 update/remove；clarify/absent 时为 None
    action: Literal["append", "replace", "update", "remove"] | None = None
    indices: list[int] = Field(default_factory=list, max_length=MAX_TARGETS)  # 被替换/修改/移除的 draft.targets 下标（0-based）
    pattern: str | None = Field(default=None, max_length=4096)  # 生效页面范围的完整 URL 正则（未要求改动时为 None）
    mask: Mask | None = None  # 屏蔽视觉样式（未要求改动时为 None）
    strategy: Strategy | None = None  # 可选的结构化定位策略（位置/前N/全部同类/条件筛选/扩整卡）


class ConfigureResult(Advice):
    """`POST /analyze` 最终返回给客户端的已校验配置结果。

    继承 `Advice` 的全部业务字段，并由服务端权威追加 `source` 标识建议来源（`fixture` 或 `external`），
    该字段不在大模型输出 Schema 中，防止模型自行伪造来源。
    """

    source: Literal["fixture", "external"]  # 建议产出源：本地模拟（fixture）或外部大模型（external）


def _clarification(data: ConfigureInput, advice: Advice, source: str) -> ConfigureResult:
    """将带有疑问、参照请求或候选项的建议安全归一化为纯澄清响应。

    防幻觉与安全收口策略：
    1. **彻底丢弃所有配置改动**：即便模型在返回 `question` 或 `choices` 的同时还附带了
       `groups`、`mask`、`pattern`、`action`，这里也全部清空，避免“一边问用户一边偷改草稿”；
    2. **清洗候选项 `choices`**：剔除不在本轮 `elements` 中的幻觉 ID、空标签、重复项，
       以及把内部编号直接泄漏进用户可见 `label` 的选项；清洗后若不足 2 项则清空（1 个选项没必要让用户选）；
    3. **脱敏用户文案**：若 `reason` 或 `question` 中意外夹带了本轮内部节点编号，替换为安全的中文兜底文案。
    """
    available = {element.id for element in data.elements}

    def includes_id(text: str) -> bool:
        """检测文案是否直接等于或内嵌了本轮内部元素编号（长度 >= 8 的长 ID 做子串扫描）。"""
        return text in available or any(node in text for node in available if len(node) >= 8)

    choices: list[Choice] = []
    for item in advice.choices:
        label = " ".join(item.label.split())
        if item.id not in available or not label or includes_id(label):
            continue
        # 按 id 和 label 双重去重，避免界面上出现两个长相相同或指向同一节点的选项。
        if any(c.id == item.id or c.label == label for c in choices):
            continue
        choices.append(Choice(id=item.id, label=label))

    # 无论上游模型是否附带了改动字段，澄清分支一律构造全新的纯 clarify 结果，丢弃全部 edits。
    question = (advice.question or "").strip()
    reason = advice.reason
    if includes_id(reason) or advice.status not in ("clarify", "absent"):
        reason = "需要先确认要屏蔽的目标。"
    if not question or includes_id(question):
        if advice.needsReference:
            question = "请在网页上点选一个能帮助定位的区域或控件。"
        else:
            question = "你想屏蔽哪一个？" if len(choices) >= 2 else "你想屏蔽哪个区域或控件？"
    return ConfigureResult(
        status="clarify",
        reason=reason,
        question=question,
        needsReference=advice.needsReference,
        choices=choices if len(choices) >= 2 else [],
        source=source,
    )


def _normalize_strategy(strategy: Strategy | None) -> Strategy | None:
    """校验并规整可选的结构化定位策略，剥离与当前 mode 互斥的冗余字段。"""
    if strategy is None:
        return None
    expand = True if strategy.expandToCard else None
    if strategy.mode == "position":
        if strategy.position is None:
            raise ValueError("invalid strategy position")
        return Strategy(mode="position", position=strategy.position, expandToCard=expand)
    if strategy.mode == "condition":
        keyword = (strategy.contains or "").strip()
        if not keyword:
            raise ValueError("invalid strategy condition")
        return Strategy(mode="condition", contains=keyword, expandToCard=expand)
    if strategy.mode == "many":
        return Strategy(mode="many", take=strategy.take, expandToCard=expand)
    return Strategy(mode="specific", expandToCard=expand)


def validate_advice(data: ConfigureInput, advice: Advice, source: str) -> ConfigureResult:
    """对模型（或本地模拟）产出的 `Advice` 执行确定性防幻觉与业务不变量校验。

    为什么有了 Pydantic `NativeOutput(Advice, strict=True)` 还要做这层校验？
    JSON Schema 只能保证“数据类型和字段名合法”（语法层），无法表达“跨字段业务约束”和
    “动态集合归属关系”（语义证据层）。本函数就是最后一道确定性代码防火墙：
    - 澄清优先：只要出现 `clarify` / `needsReference` / `question` / `choices` 任一信号，
      一律走 `_clarification` 并剥离所有修改；
    - 纠错护栏：若本轮是浏览器验证失败后的 `correction` 重查，只允许返回 `found`（重新定位），
      不允许趁机改成 `update`/`remove` 误删用户已有草稿；
    - 节点归属与唯一性防幻觉：逐个核对 `group.ids` 是否属于本轮 `data.elements`，并通过
      `available.remove(node)` 保证同一个元素不会被重复放进多个分组；任何编造 ID 或过期历史 ID
      立刻抛出 `ValueError`（由路由层映射为 HTTP 422 `INVALID_EVIDENCE`，且不做无意义重试）；
    - 单目标模式降级：开启 `singleTarget=True` 后，若模型仍返回多组独立目标，自动降级为
      `clarify` 让用户先选其中一项；若草稿已有目标，强制将动作修正为 `replace` 而非 `append`；
    - 草稿下标与容量边界：校验 `indices` 无重复且未越界，替换/追加后的目标总数不超过 `MAX_TARGETS`（32）。

    Args:
        data: 本轮已通过入参校验的请求证据。
        advice: 模型或本地模拟生成的原始结构化建议。
        source: 建议来源标识（`"fixture"` 或 `"external"`）。

    Returns:
        通过全部防幻觉校验的最终 `ConfigureResult`。

    Raises:
        ValueError: 模型引用了不存在/重复的节点编号、越界草稿下标或非法动作组合时抛出，
            路由层会捕获为 HTTP 422 `INVALID_EVIDENCE`。
    """
    # 1. 澄清优先：任何追问/参照/选项信号都优先收口为安全澄清，严禁边提问边改草稿。
    if advice.status == "clarify" or advice.needsReference or advice.question or advice.choices:
        return _clarification(data, advice, source)
    if advice.status == "absent":
        return ConfigureResult(status="absent", reason=advice.reason, source=source)

    # 2. 纠错轮次护栏：重新查找定位时，不允许偏离为删除/修改草稿属性，未找到则退回澄清保留原草稿。
    if data.correction and advice.status != "found":
        return ConfigureResult(
            status="clarify",
            reason="重新查找时仍未确认目标，已保留原草稿。",
            question="你要屏蔽哪个区域或控件？",
            source=source,
        )

    # 3. 校验草稿目标下标：禁止重复下标或超出当前 draft.targets 边界。
    draft = data.draft
    count = len(draft.targets) if draft else 0
    selected = advice.indices
    if len(set(selected)) != len(selected) or any(i < 0 or i >= count for i in selected):
        raise ValueError("invalid target reference")

    if advice.status == "found":
        # 4a. found 分支：必须至少给出一个分组，且 action 只能是 append/replace（或省略默认为 append）。
        if not advice.groups or advice.action not in (None, "append", "replace"):
            raise ValueError("invalid grouping")

        # 核心防幻觉检查：所有引用 id 必须在本轮 elements 白名单内，且每个 id 至多被消费一次。
        available = {element.id for element in data.elements}
        for group in advice.groups:
            for node in group.ids:
                if node not in available:
                    raise ValueError("unknown or repeated node")
                available.remove(node)

        # 单目标模式保护：模型返回了多个独立分组时，不直接报错而是友好转为多选澄清。
        if data.singleTarget and len(advice.groups) > 1:
            choices = (
                [
                    Choice(id=group.ids[0], label=group.name.strip()[:80])
                    for group in advice.groups[:3]
                ]
                if all(len(group.ids) == 1 and group.name.strip() for group in advice.groups)
                else []
            )
            return _clarification(
                data,
                Advice(
                    status="clarify",
                    reason="这一轮涉及多个独立目标。",
                    question="这一轮想先配置哪一项？确认后可以继续采集其他目标。",
                    choices=choices,
                ),
                source,
            )

        # 单目标模式下如果当前草稿已有目标，重新定位应替换当前目标而非追加第二条。
        if data.singleTarget and count and advice.action != "replace":
            advice.action = "replace"
            advice.reason = "已重新定位当前目标，请核对页面上的高亮范围。"
        else:
            advice.action = advice.action or "append"

        replacing = advice.action == "replace"
        if replacing and not count:
            raise ValueError("nothing to replace")
        # 替换时若 indices 为空表示替换 activeIndex（即移除 1 条）；总目标数不得超过 32。
        removed = (len(selected) or 1) if replacing else 0
        if count - removed + len(advice.groups) > MAX_TARGETS:
            raise ValueError("too many targets")
        advice.strategy = _normalize_strategy(advice.strategy)
    else:
        # 4b. update 分支：仅修改草稿元信息（网址正则/屏蔽样式）或移除目标，不允许顺带返回新元素 groups。
        if advice.groups or advice.action not in (None, "update", "remove"):
            raise ValueError("unexpected mutation")
        advice.strategy = None
        advice.action = advice.action or "update"
        # 移除操作必须有可删目标，且不能混杂 mask/pattern 变更，保持语义单一清晰。
        if advice.action == "remove" and (not count or advice.mask or advice.pattern):
            raise ValueError("invalid removal")

    return ConfigureResult(**advice.model_dump(), source=source)
