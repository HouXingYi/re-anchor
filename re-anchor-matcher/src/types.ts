/**
 * @fileoverview 匹配引擎核心类型与数据结构定义。
 *
 * 本文件职责：
 * - 集中声明指纹协议（`FingerprintV1`）、编译计划（`Plan`）、匹配决策与诊断证据
 *   （`MatchResult`、`VerificationEvidence`、`Evidence`）、增量变更（`Delta`）以及
 *   DOM 适配器接口（`RootAdapter`、`LocalRootAdapter`）等所有共享类型契约。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：无内部模块依赖，作为整个 `@re-anchor/matcher` 包最底层的类型基座。
 * - 下游：被 `src/index.ts` 完整对外导出，并被 `src/core/*`、`src/dom/*`、`src/matchers/*`
 *   全部实现模块及外部接入方共同引用。
 */

/**
 * 单个 DOM 特征断言规则（支持原子特征与布尔逻辑组合）。
 *
 * 可用于目标的硬条件（`must`）、排除条件（`exclude`）、行单元前置条件（`units.must`）
 * 以及加权软信号（`signals`）。
 */
export type Feature =
  /** 语义角色（ARIA/原生角色）、可访问名称、归一化文本内容或小写标签名精确匹配 */
  | { kind: 'role' | 'name' | 'text' | 'tag'; equals: string }
  /** 指定 DOM 属性的原值精确匹配 */
  | { kind: 'attribute'; name: string; equals: string }
  /**
   * 基于 CSS 选择器的结构位置特征：
   * - `ancestor`：在当前边界内存在匹配该 CSS 的祖先元素
   * - `self`：候选元素自身匹配该 CSS
   * - `descendant`：候选元素子树中存在匹配该 CSS 的后代元素
   * - `layoutDescendant`：候选元素子树中存在具有布局框（参与排版）的匹配后代
   * - `adjacent`：同一边界内的前一个或后一个兄弟元素匹配该 CSS
   */
  | { kind: 'ancestor' | 'self' | 'descendant' | 'layoutDescendant' | 'adjacent'; css: string }
  /** 候选元素是否具备可见尺寸（非隐藏、非透明、具有正宽高布局框） */
  | { kind: 'visible'; equals: boolean }
  /** 组合特征：`any` 表示至少满足一项，`all` 表示全部满足 */
  | { kind: 'any' | 'all'; conditions: Feature[] }
  /** 逻辑取反特征 */
  | { kind: 'not'; condition: Feature }

/**
 * 带权重的软证据特征（用于候选打分与 L1 局部恢复）。
 * 权重需为 `(0, 1000]` 范围内的有限正数。
 */
export type Signal = Feature & { weight: number }

/**
 * 行内单字段条件断言。
 * 用于 `mode: 'condition'` 模式下筛选满足业务字段条件的行或候选容器。
 */
export type RowField = {
  /** 在行内定位字段元素的 CSS 选择器；传 `:scope` 表示直接读取行元素自身 */
  css: string
  /** 比较运算符：文本包含/相等，或严格单数值的小于/大于/小于等于/大于等于 */
  op: 'contains' | 'equals' | 'lt' | 'gt' | 'lte' | 'gte'
  /** 期望对比值（数值运算符在编译期会校验其可解析为有限数字） */
  value: string
  /** 可选属性名；缺省时读取字段元素的归一化文本内容 */
  attribute?: string
}

/**
 * 行级复合条件：主条件可附加最多 3 条 `and` 同行交集条件。
 */
export type RowCondition = RowField & { and?: RowField[] }

/**
 * 相邻矩形网格布局组描述（如轮播大图旁边的 N×M 推荐卡片网格）。
 * 用于在不依赖卡片文案或 DOM 顺序的前提下，按相对几何卡位精准定位一组元素。
 */
export type LayoutGroup = {
  /** 在区域直接子元素中唯一标识参照锚点（如主图/轮播位）的 CSS 选择器 */
  anchorCss: string
  /** 目标网格位于锚点元素的哪一侧（左侧或右侧） */
  side: 'left' | 'right'
  /** 期望完整网格的总行数（合法范围：2~6） */
  rows: number
  /** 期望完整网格的总列数（合法范围：2~6） */
  columns: number
  /** 可选：仅选取第 `row` 行（从 1 开始）；不可与 `cells` 同时指定 */
  row?: number
  /** 可选：仅选取第 `column` 列（从 1 开始）；不可与 `cells` 同时指定 */
  column?: number
  /** 可选：精确选取指定 `(row, column)` 卡位列表（1 基坐标，不可重复） */
  cells?: { row: number; column: number }[]
}

/**
 * 悬浮面板（Popover / 下拉菜单）锚点关系描述。
 * - `idref`：触发器通过 `aria-controls` / `aria-owns` / `popovertarget` 引用面板的唯一 `id`
 * - `container`：触发器与面板同属一个非顶层、唯一的局部容器 `containerCss`
 */
export type PopupAnchor =
  | { triggerCss: string; relation: 'idref' }
  | { triggerCss: string; relation: 'container'; containerCss: string }

/**
 * 从顶层文档向内逐层穿透的文档根跳点。
 * - `openShadow`：进入唯一宿主元素的开放 ShadowRoot
 * - `frame`：进入唯一同源 `<iframe>` 的 `contentDocument` 并校验 origin 与路径前缀
 */
export type RootHop =
  | { kind: 'openShadow'; host: { css: string } }
  | { kind: 'frame'; host: { css: string }; origin: string; pathHint?: string }

/**
 * v1 版元素匹配指纹规范（编译输入契约）。
 * 完整声明了页面作用域、业务区域、行单元、对象身份、目标特征及就绪/覆盖核验策略。
 */
export type FingerprintV1 = {
  /** 指纹协议版本号，当前仅支持 `1` */
  schemaVersion: 1
  /** 匹配引擎策略标识，当前仅支持 `'dom-v1'` */
  enginePolicy: 'dom-v1'
  /** 人类可读的业务意图说明（最大 4096 字符） */
  intent: string
  /**
   * 可选的高层选择模式：
   * - `specific`：锁定单个目标（配合 `identity` 可跨换序跟踪指定行）
   * - `position`：按文档顺序取第 `position` 项（从 1 开始）
   * - `many`：批量匹配同类集合（有 `units` 时逐行匹配，否则匹配直接候选）
   * - `condition`：仅保留满足 `condition` 的行或候选
   */
  mode?: 'specific' | 'position' | 'many' | 'condition'
  /** 当 `mode === 'position'` 时的 1 基目标序号（范围：1 ~ 1,000,000） */
  position?: number
  /** 当 `mode === 'condition'` 时的行级筛选条件 */
  condition?: RowCondition
  /** 页面与文档根作用域约束（源站、路径前缀及从外到内的根穿透链） */
  scope: { origin: string; pathPrefix: string; roots: RootHop[] }
  /** 可选业务区域约束；结构同构的多个容器可通过 `heading` 标题进一步消歧 */
  region?: { css: string; cardinality: 'one'; heading?: { css: string; equals: string } }
  /** 可选行单元定义：枚举期望覆盖的列表行及其唯一业务键属性名 */
  units?: { css: string; unitKey?: string; must?: Feature[] }
  /** 可选对象身份约束：锁定业务键属性等于 `expected` 的指定行 */
  identity?: { kind: 'unitKeyEquals'; key: string; expected: string }
  /** 目标元素匹配定义 */
  target: {
    /** 目标基数：`one`（单个）、`onePerUnit`（每行一个）、`many`（多项集合） */
    cardinality: 'one' | 'onePerUnit' | 'many'
    /** 可选：相邻矩形网格布局组约束 */
    layoutGroup?: LayoutGroup
    /** 可选：悬浮面板锚点关系约束 */
    popup?: PopupAnchor
    /** 可选：仅取按文档顺序排列的前 `take` 项（范围：1~32，缺项时整体中止） */
    take?: number
    /** 直接定位候选的 CSS 选择器列表（1~12 条） */
    css: string[]
    /** 候选必须全部满足的硬性特征列表 */
    must: Feature[]
    /** 命中任意一条即强制排除的特征列表 */
    exclude: Feature[]
    /** 用于打分排序与 L1 局部恢复的加权软特征列表 */
    signals: Signal[]
  }
  /** 就绪状态、覆盖证明与空状态核验策略 */
  verify: {
    /** 就绪判据：`regionVisible`（区域渲染）或 `documentReady`（文档解析完成） */
    ready: 'regionVisible' | 'documentReady'
    /** 可选：要求文档根内必须已出现该就绪标记选择器 */
    readyCss?: string
    /** 可选：空状态证据选择器（当列表合法为空时需可见） */
    emptyCss?: string
    /** 覆盖率证明策略：`eachUnit`（逐行）、`specifiedUnit`（指定行）或 `target`（无行约束） */
    coverage: 'eachUnit' | 'specifiedUnit' | 'target'
    /** 空集处理策略：`requireEvidence`（见空态证据判 `empty`）或 `reject`（拒绝空集） */
    empty: 'requireEvidence' | 'reject'
  }
}

/** CSS-First 规则（`css-v1`）支持的可选文本内容过滤操作符 */
export type TextFilterOp = 'contains' | 'equals' | 'notContains'

/** CSS-First 规则的可选文本内容过滤条件（弥补纯 CSS 选择器无法按文本筛选的短板） */
export type TextFilter = {
  /** 过滤操作符：`contains`（包含）、`equals`（精确等于）、`notContains`（不包含） */
  op: TextFilterOp
  /** 期望比较的文本值（归一化匹配，最长 256 字符） */
  value: string
}

/**
 * v2 版 CSS-First 元素屏蔽规则（`css-v1`）。
 * 以标准 CSS 选择器为第一公民，支持可选备用路径与可选文本内容过滤，极简透明、人眼和 AI 均可直接读写。
 */
export type SelectorRuleV2 = {
  /** 规则协议版本号，固定为 `2` */
  schemaVersion: 2
  /** 匹配引擎策略标识，固定为 `'css-v1'` */
  enginePolicy: 'css-v1'
  /** 人类可读的业务意图或展示名称（最大 4096 字符） */
  intent: string
  /** 页面与文档根作用域约束（源站、路径前缀及从外到内的根穿透链） */
  scope: { origin: string; pathPrefix: string; roots: RootHop[] }
  /** 核心标准 CSS 选择器（支持 `:has` / `:not` / `:nth-of-type` / 逗号并集 `,` 等） */
  selector: string
  /** 可选：点选时采集的备用 CSS 选择器列表（仅主选择器命中 0 时依次兜底） */
  fallbackSelectors?: string[]
  /** 可选：在 CSS 命中集合上叠加的文本内容过滤条件 */
  textFilter?: TextFilter
}

/** 匹配引擎支持的规则联合类型：新架构 `SelectorRuleV2`（css-v1）与历史兼容 `FingerprintV1`（dom-v1）。 */
export type RuleBundle = FingerprintV1 | SelectorRuleV2

/**
 * 经 `compile` 校验、规整并深度冻结后的不可变执行计划。
 * 可在多次 `query`、`observe` 和 `checkTarget` 调用间安全复用。
 */
export type Plan = {
  /** 规整并冻结后的规则快照 */
  readonly bundle: RuleBundle
  /** 从规则各字段提取出的全部去重 CSS 选择器（用于首次查询前在浏览器中预验语法） */
  readonly selectors: readonly string[]
  /** 影响匹配结果的全部小写属性名集合（用于 MutationObserver 过滤无关属性变动） */
  readonly attributes: readonly string[]
  /** 编译时对应的 SDK 版本号 */
  readonly sdkVersion: string
}

/**
 * 查询执行模式：
 * - `live`：实时轻量模式（用于观察器与事件同步复核，不采集详细候选诊断，允许先于 DOMContentLoaded 生效）
 * - `verify`：完整核验模式（采集 `verification` 统计与候选打分明细，等待完整文档）
 * - `css`：纯原始 CSS 模式（仅返回 `target.css` 的直接查询命中，不做硬条件/评分/覆盖判断）
 */
export type Mode = 'live' | 'verify' | 'css'

/**
 * 匹配评估的最终裁决状态：
 * - `matched`：完整通过所有硬约束、评分阈值与覆盖要求
 * - `waiting`：区域未挂载/隐藏、面板关闭或页面仍处于加载/忙碌态，需等待
 * - `empty`：明确证实当前无符合条件的业务项（见空态证据或条件筛空）
 * - `uncertain`：存在歧义并列、覆盖未证明、身份冲突、预算耗尽或悬浮面不安全等不确定性
 * - `mismatch`：目标缺失、证据不足、对象消失或布局变化导致明确不匹配
 * - `unavailable`：超出 URL 作用域或 Shadow/iframe 根链不可进入
 */
export type Decision = 'matched' | 'waiting' | 'empty' | 'uncertain' | 'mismatch' | 'unavailable'

/**
 * DOM 元素的不透明稳定引用令牌。
 * 仅在创建它的适配器实例与对应文档代次（`epoch`）内有效，脱离文档后自动解析为 `null`。
 */
export type NodeRef = {
  /** 元素所属文档根（Document 或 ShadowRoot）的随机标识 */
  rootId: string
  /** 适配器所属文档代次标识，防止跨页面/跨实例误解析 */
  epoch: string
  /** 适配器内单调递增的节点令牌 */
  token: string
}

/**
 * 单条冲突或异常诊断证据。
 */
export type Evidence = {
  /** 机器可读的原因码（如 `TARGET_MISSING`、`INSUFFICIENT_EVIDENCE`、`AMBIGUOUS`、`ROOT_UNAVAILABLE` 等） */
  reasonCode: string
  /** 若冲突发生在某一行单元内，记录该行的业务键或行令牌 */
  unitRef?: string
  /** 该行最高分候选的归一化得分（0~1） */
  score?: number
  /** 第一名与第二名候选的得分领先差 */
  runnerUpGap?: number
  /** 当跨根失败时，记录失败发生在 `scope.roots` 中的跳点索引 */
  rootHop?: number
  /** 最高分候选在每条 `signals` 上的命中向量（0 或 1） */
  featureScores?: number[]
}

/**
 * 核验模式（`verify` / `css`）下产出的结构化覆盖与候选诊断明细。
 */
export type VerificationEvidence = {
  /** 直接 CSS 选择器在根内命中的原始元素总数（未裁剪前） */
  rawCount: number
  /** 期望覆盖的行单元数量；无行定义（如纯 `many` 或无 `units`）时为 `null` */
  unitCount: number | null
  /** 已成功匹配并覆盖的行单元键列表 */
  coveredUnits: string[]
  /** 直接命中被各类过滤阶段排除的计数汇总（如 `outsideRegion`、`outsideUnit`、`excluded`、`requiredCondition`） */
  excluded: { reason: string; count: number }[]
  /** 参与打分裁决的候选明细（上限 100 条），用于调试与人工确认预览 */
  candidates?: {
    /** 候选元素引用 */
    ref: NodeRef
    /** 候选归一化得分 */
    score: number
    /** 是否来自 L0 直接 CSS 命中（`false` 表示来自 L1 局部恢复扫描） */
    direct: boolean
    /** 与 `target.signals` 一一对应的命中向量（0/1） */
    featureScores: number[]
    /** 是否被选为该组的最终胜出者 */
    winner: boolean
  }[]
}

/**
 * 单次匹配评估的完整输出报告。
 */
export type MatchResult = {
  /** 本次评估的最终裁决状态 */
  decision: Decision
  /** 非 `matched`（或细化状态）时的机器可读原因码 */
  reasonCode?: string
  /** 命中来源：`direct`（全为 L0 直接命中）、`local`（含 L1 局部恢复命中）、`none`（无命中） */
  source: 'direct' | 'local' | 'none'
  /** 已独立证明命中的目标元素引用列表（即使整体未通过，仍可能包含部分已证明的行） */
  targets: NodeRef[]
  /** 导致整体未完全匹配的冲突诊断列表（上限 100 条） */
  conflicts: Evidence[]
  /** 未能产出合法胜出者的行单元标识列表 */
  missingUnits: string[]
  /** 仅在 `verify` 与 `css` 模式下附带的详细核验证据 */
  verification?: VerificationEvidence
  /** 本次评估耗时（毫秒，基于 `performance.now()`） */
  elapsedMs: number
  /** 适配器绑定的文档代次标识 */
  documentEpoch: string
  /** 观察上下文的递增修订号（单次查询为 0，观察器每次重扫递增） */
  contextRevision: number
  /** 执行本次评估的 SDK 版本号 */
  sdkVersion: string
}

/**
 * 观察器推送的增量变更快照。
 */
export type Delta = {
  /** 当前订阅内单调递增的事件序号（首帧从 1 开始） */
  sequence: number
  /** 相比上一帧新增命中的目标引用列表 */
  added: NodeRef[]
  /** 相比上一帧不再命中的目标引用列表 */
  removed: NodeRef[]
  /** 当前帧的完整匹配结果 */
  current: MatchResult
}

/**
 * 通用根适配器接口（兼容同步本地适配器与异步跨帧/跨进程代理适配器）。
 */
export interface RootAdapter {
  /** 按指定模式对执行计划执行一次匹配查询 */
  query(plan: Plan, mode: Mode): MatchResult | Promise<MatchResult>
  /** 订阅执行计划的结果变更，首帧立即回调一次，返回退订清理函数 */
  observe(plan: Plan, onChange: (delta: Delta) => void): () => void
}

/**
 * 浏览器本地同步 DOM 适配器接口。
 * 除同步 `query` 外，还提供 `NodeRef` 反解和捕获阶段事件路径同步复核能力。
 */
export interface LocalRootAdapter extends RootAdapter {
  /** 在本地文档上同步执行一次匹配查询 */
  query(plan: Plan, mode: Mode): MatchResult
  /** 将本适配器签发的 `NodeRef` 反解为仍在文档中的真实 DOM 元素；失效时返回 `null` */
  resolve(ref: NodeRef): Element | null
  /**
   * 在事件捕获阶段同步复核 `event.composedPath()` 是否命中当前规则。
   * 返回 `'match'`（确认命中）、`'exclude'`（确认非目标）或 `'uncertain'`（状态不确定，交由调用方保守处理）。
   */
  checkTarget(plan: Plan, path: EventTarget[]): 'match' | 'exclude' | 'uncertain'
}

/**
 * 可作为查询或观察起点的 DOM 根类型（文档或开放 ShadowRoot）。
 */
export type DomRoot = Document | ShadowRoot
