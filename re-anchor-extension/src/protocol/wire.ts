/**
 * @file 扩展内部消息协议、路由类型别名、数量上限及候选截断工具。
 *
 * 上下游位置：
 * - 上游：由 `contracts/relay.d.ts`、`contracts/policy.d.ts` 与 `@re-anchor/matcher` 提供跨包协议类型。
 * - 下游：被中继页（`relay/relay.ts`）、后台路由（`background/*`）、内容脚本（`content/*`）、
 *   点选器（`picker/*`）、发现层（`discovery/*`）和定位层（`locator/*`）共同引用，是扩展内唯一消息契约出口。
 */
import type { Route } from '../../../contracts/relay'
import type {
  AdviceStrategy,
  Target,
  Mask,
  IndexedElement,
  TargetGroup,
  TextFilter,
} from '../../../contracts/policy'
export type { Outbound, Route } from '../../../contracts/relay'
import type { FingerprintV1, RootHop, RuleBundle } from '@re-anchor/matcher'

/** 规则作用域类型别名，描述顶层 origin、路径前缀及 frame / openShadow 根链。 */
export type Scope = FingerprintV1['scope']

/** 一次批量解析请求中的目标分组（包含目标名称和本轮发现的元素编号列表）。 */
export type ElementGroup = TargetGroup

/** 页面元素发现阶段产出的单条结构化索引项。 */
export type DiscoveredElement = IndexedElement

/** 单次发现返回给 AI / 宿主的最大元素数量预算，避免超大页面撑爆上下文或 IPC 负载。 */
export const elementLimit = 300

/** 单次解析允许生成的最大目标规则条数上限，防止误选产生失控规则集。 */
export const targetLimit = 32

/**
 * 在候选元素超过 {@link elementLimit} 时执行优先级截断，优先保留当前选区、参照元素以及用户意图命中的控件与分区，
 * 同时保持最终列表的相对 DOM 顺序，并修复因父区域被裁剪导致的悬空 `parentId`。
 *
 * @param items 当前文档或跨 frame 合并后的全部候选元素
 * @param intent 用户自然语言意图，用于关键词加权匹配
 * @param preferredId 当前草稿已选层级在本轮对应的候选编号（最高优先级）
 * @param referenceId 用户新点选参照元素在本轮对应的候选编号（最高优先级）
 * @returns 不超过 {@link elementLimit} 条且父子引用完备的候选元素数组
 */
export function shortlist(
  items: DiscoveredElement[],
  intent: string,
  preferredId?: string,
  referenceId?: string,
) {
  if (items.length <= elementLimit) return items
  const query = intent.toLocaleLowerCase()
  const priority = (item: DiscoveredElement) => {
    // 优先级 4：当前草稿选中项与点选参照必须保留，保证多轮对话不断链
    if (item.id === preferredId || item.id === referenceId) return 4
    // 去掉括号备注与尾部计数（如“点赞（Q）”“订阅 6881”）后再与意图做子串匹配
    const label = item.name
      .toLocaleLowerCase()
      .split(/[（(]|\s+\d/)[0]
      .trim()
    if (label && query.includes(label)) return 3
    // 优先级 2：所属分区路径中任一段被用户意图提及
    if (
      item.region &&
      item.region
        .split(' / ')
        .some((region) => region && query.includes(region.toLocaleLowerCase()))
    )
      return 2
    // 优先级 0：远离首屏（y < 0 或 y >= 1000）的元素延后保留
    if (item.rect.y < 0 || item.rect.y >= 1000) return 0
    // 视口内元素中，区域容器（1.5）略优先于普通单控件（1），以便保留结构层级
    return item.kind === 'region' ? 1.5 : 1
  }
  const ranked = items
    .map((item) => ({ item, rank: priority(item) }))
    .sort((a, b) => b.rank - a.rank)
  const selected = new Set(ranked.slice(0, elementLimit).map((entry) => entry.item.id))
  // 单文档与跨框架预算都可能滤掉父级，退到最近的保留区域，绝不发送悬空编号。
  const parents = new Map(items.map((item) => [item.id, item.parentId]))
  return items
    .filter((item) => selected.has(item.id))
    .map((item) => {
      let id = item.parentId
      while (id && !selected.has(id)) id = parents.get(id)
      return id === item.parentId ? item : { ...item, parentId: id }
    })
}

/**
 * 基于文档纪元（`documentEpoch`）生成短前缀，用于给同一文档内注册的元素/证据 ID 加上文档归属标记。
 * 仅用于扩展内路由；文档重载后会生成全新 `documentEpoch`，旧编号自动失效且无法被误路由到新文档。
 *
 * @param epoch 内容脚本启动时生成的随机文档纪元字符串
 * @returns 形如 `e<36进制段1>_<36进制段2>_` 的文档唯一前缀
 */
export const documentPrefix = (epoch: string) =>
  'e' +
  epoch
    .split('-')
    .slice(0, 2)
    .map((n) => Number(n).toString(36))
    .join('_') +
  '_'

/** 下发到内容脚本执行长期/临时屏蔽的单条守卫规则载荷。 */
export type Guard = Pick<Target, 'id' | 'revision' | 'mask' | 'enabled'> & {
  fingerprint: RuleBundle
}

/** 宿主通过中继页向内容脚本发送控制命令时的统一参数载荷。 */
export interface Payload {
  /** 是否启用二次深度探索模式（放宽局部小型容器的发现阈值）。 */
  explore?: boolean
  /** 目标元素编号、层级编号或悬浮面板核验证据编号。 */
  id?: string
  /** 当前草稿对应的已选层级编号，用于判断是否允许围绕当前封面扩展为整张卡片。 */
  selectedLayerId?: string
  /** 用户新点选的参照元素编号，用于二次发现和解析时校验参照仍存活。 */
  referenceId?: string
  /** 批量解析（`capture.resolve`）提交的分组列表。 */
  groups?: ElementGroup[]
  /** Agent 输出的可选结构化策略指令（位置 / 前 N / 全部同类 / 条件筛选 / 扩整卡）。 */
  strategy?: AdviceStrategy | null
  /** 用户的自然语言意图文本。 */
  intent?: string
  /** 批量预览（`matcher.previewGroup`）提交的指纹数组。 */
  fingerprints?: RuleBundle[]
  /** 单目标预览、快照或临时屏蔽使用的指纹对象。 */
  fingerprint?: RuleBundle
  /** CSS-First 模式：待测试或验证的 CSS 选择器。 */
  selector?: string
  /** CSS-First 模式：可选的文本内容过滤条件。 */
  textFilter?: TextFilter | null
  /** 开关标志，用于控制高亮提示（`capture.hint`）或临时屏蔽（`matcher.block`）启停。 */
  enabled?: boolean
  /** 临时屏蔽或长期策略的视觉遮蔽模式（`overlay` / `blur` / `transparent`）。 */
  mode?: Mask
  /** 长期策略同步（`policy.apply`）下发的目标规则集合。 */
  targets?: Guard[]
  /** 宿主侧同步的顶层页面最新 URL（应对 SPA 无刷新跳转）。 */
  url?: string
}

/** 宿主经中继页与 Service Worker 路由到具体文档的命令消息。 */
export type Command = Route & {
  kind: 'command'
  requestId: string
  method: string
  payload?: Payload
}

/** 父文档发现子 iframe 后向 Service Worker 上报的父子拓扑链接消息。 */
export type Link = {
  kind: 'link'
  /** 子文档上报的文档纪元，用于精准绑定具体的子文档端口。 */
  childEpoch: string
  /** 子文档所在的 origin，用于跨源安全校验。 */
  origin: string
  /** 从当前父文档到该子 iframe 的根链片段（含前置 openShadow 宿主和 frame 宿主）。 */
  roots: RootHop[]
  /** 子 iframe 内容区左上角相对父文档视口的 X 偏移（含边框 `clientLeft`）。 */
  x: number
  /** 子 iframe 内容区左上角相对父文档视口的 Y 偏移（含边框 `clientTop`）。 */
  y: number
}

/**
 * 生成 128 位密码学随机标识，用于文档纪元（`documentEpoch`）与内部子请求 `requestId`。
 *
 * @returns 由 4 组无符号 32 位随机整数拼接的标识字符串
 */
export const randomId = () => crypto.getRandomValues(new Uint32Array(4)).join('-')

/** 允许从宿主经由 Service Worker 分发到内容脚本的全部合法控制方法白名单。 */
export const controlMethods = new Set([
  'capture.discover',
  'capture.resolve',
  'capture.layer',
  'capture.attested',
  'capture.hint',
  'matcher.previewGroup',
  'capture.pick',
  'capture.stop',
  'capture.cancel',
  'capture.snapshot',
  'matcher.preview',
  'matcher.clear',
  'matcher.block',
  'policy.apply',
  'selector.context',
  'selector.test',
])
