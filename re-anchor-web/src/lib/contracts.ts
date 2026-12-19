/**
 * 本文件职责：集中定义并转发前端工作台使用的领域类型契约（工作区枚举、AI 配置结果、点选目标、匹配证据、保存去向等）。
 * 在界面/业务链路中的位置：位于 src/lib/ 基础契约层，桥接跨子项目的共享协议 contracts/policy.d.ts 与前端各业务模块。
 */

import type {
  Advice,
  FP,
  Listing,
  ResolutionIssue,
  Snapshot,
  Target,
} from '../../../contracts/policy'
export type * from '../../../contracts/policy'

/** 顶层工作区标识：browse 为「浏览与采集」，policies 为「访问策略」管理。 */
export type Workspace = 'browse' | 'policies'

/** 单个定位候选方案，供用户在多个匹配粒度之间切换。 */
export interface Candidate {
  name: string
  fingerprint: FP
  count?: number
  explanation?: string
}

/**
 * 经桌面端解析后的 AI 配置建议结果。
 * 在共享协议 Advice 基础上将原始 groups 替换为已解析的页面点选目标 picks，并附带未解析项及诊断信息。
 */
export type ConfigResult = Omit<Advice, 'groups'> & {
  picks: PickedTarget[]
  unresolved: string[]
  issues?: ResolutionIssue[]
  fragmented?: string
  directChoice?: boolean
}

/** 从网页点选或由 AI 解析出的目标载体，包含基础指纹、可选层级、多候选方案及浮层展开证据 ID。 */
export interface PickedTarget {
  name?: string
  ids?: string[]
  layers?: { id: string; name: string }[]
  layerId?: string
  evidenceId?: string
  pickedContextHtml?: string
  summary?: string
  intent: string
  fingerprint: FP
  candidates: Candidate[]
  clarification?: {
    kind: string
    reason?: string
    heading?: string
    linkCount?: number
    siblingIndex?: number
    siblingCount?: number
    label?: string
  }
}

/** 扩展侧对单条指纹在当前文档中执行匹配后返回的实时验证证据。 */
export interface Evidence {
  count: number
  decision: string
  documentEpoch: string
  contextRevision: number
  source: string
  sdkVersion: string
  reasonCode?: string
  items?: string[]
  labels?: string[]
  conflicts?: unknown[]
  missingUnits?: string[]
}

/** 从策略管理页跳转到采集页时携带的目标归属上下文（指定策略、指定规则或替换既有目标）。 */
export interface Destination {
  policyId?: string
  ruleId?: string
  replace?: Target
}

/** 带采集快照（DOM 与截图）的屏蔽目标详情，用于策略详情弹窗和冻结页面查看器。 */
export type Detail = Target & { snapshot: Snapshot }

/** 创建一份空的策略/规则/目标聚合清单，用于初始化与测试夹具。 */
export const emptyListing = (): Listing => ({
  policies: [],
  rules: [],
  targets: [],
})
