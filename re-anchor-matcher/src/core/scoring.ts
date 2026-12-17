/**
 * @fileoverview 候选打分与胜出裁决器（Candidate Scoring & Decision）。
 *
 * 本文件职责：
 * - 根据指纹配置的软信号权重，对单个候选元素计算归一化得分与独立证据分组数（`rank`）。
 * - 对同一行或同一边界内的候选打分列表执行胜出判定（`decide`），基于最低得分阈值、
 *   独立证据数量下限以及第一/二名领先差阈值，区分明确命中、证据不足与近似并列歧义。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `src/dom/candidates.ts` 调用 `rank` 为每个通过硬条件的候选生成打分记录；
 *   由 `src/core/resolve.ts` 调用 `decide` 对行内候选组做最终裁决。
 * - 下游：仅依赖 `src/types.ts` 的类型定义，属于纯函数算法模块，无 DOM 副作用。
 */

import type { Signal } from '../types.js'

/** 胜出候选必须达到的最低归一化得分阈值（总存储权重为分母） */
const minimum = 0.85

/** 存在多个候选时，第一名相对第二名必须保持的最小得分领先差（防止近似并列误选） */
const lead = 0.15

/**
 * 将一条软信号归入对应的独立证据分组。
 *
 * 设计原因：可访问名称（`name`）与可见文本（`text`）通常来源于同一处按钮文案，
 * 两者同时命中不能视为两条独立证据，因此合并到 `'label'` 组；
 * 不同属性名（`attribute:<name>`）视为各自独立的证据维度；其余特征类型各自独立成组。
 */
function evidenceGroup(signal: Signal) {
  if (signal.kind === 'name' || signal.kind === 'text') return 'label'
  if (signal.kind === 'attribute') return 'attribute:' + signal.name
  return signal.kind
}

/**
 * 单个候选元素的打分结果。
 *
 * @template T 候选承载对象类型（运行时通常为 `Element`）
 */
export type Rank<T> = {
  /** 候选对象本身 */
  item: T
  /** 归一化总得分（范围 `0 ~ 1`） */
  score: number
  /** 命中的独立证据分组数量（同源 `name`/`text` 仅计 1 组） */
  independent: number
  /** 与 `target.signals` 一一对应的命中向量（命中为 `1`，未命中为 `0`） */
  featureScores: number[]
  /** 是否来自 L0 直接 CSS 命中（`false` 表示来自 L1 局部恢复扫描） */
  direct: boolean
}

/**
 * 按指纹软信号列表为单个候选计算归一化得分与独立证据数。
 *
 * 记分规则：
 * - 当配置了软信号（`total > 0`）时，以全部存储信号的总权重为分母，`score = earned / total`；
 * - 当未配置任何软信号（纯 CSS 规则，`total === 0`）时，直接 CSS 命中得 `1`，非直接候选得 `0`
 *   （即纯 CSS 规则不具备 L1 软特征恢复能力）。
 *
 * @param item 候选对象
 * @param direct 是否为直接 CSS 选择器命中的候选
 * @param signals 软信号配置列表
 * @param matches 单条信号求值回调
 * @returns 候选打分明细 `Rank<T>`
 */
export function rank<T>(
  item: T,
  direct: boolean,
  signals: Signal[],
  matches: (signal: Signal) => boolean,
): Rank<T> {
  let total = 0
  let earned = 0
  const groups = new Set<string>()
  const featureScores = signals.map((signal) => {
    total += signal.weight
    if (!matches(signal)) return 0
    earned += signal.weight
    groups.add(evidenceGroup(signal))
    return 1
  })
  return {
    item,
    score: total ? earned / total : Number(direct),
    direct,
    independent: groups.size,
    featureScores,
  }
}

/**
 * 对同一候选组执行胜出裁决。
 *
 * 裁决规则：
 * 1. 候选组为空 → 返回 `TARGET_MISSING`；
 * 2. 第一名得分 `< 0.85`，或配置了软信号但独立证据组 `< 2` → 返回 `INSUFFICIENT_EVIDENCE`；
 * 3. 存在第二名且 `best.score - second.score < 0.15`（带 `Number.EPSILON` 容差修正 IEEE 754
 *    浮点减法精度误差）→ 返回 `AMBIGUOUS`；
 * 4. 其余情况 → 确认 `best` 为唯一胜出者。
 *
 * @param candidates 当前候选组内的全部打分候选
 * @param hasSignals 当前规则是否配置了软信号（影响是否强制要求 `>= 2` 类独立证据）
 * @returns 包含诊断信息（得分、特征向量、领先差）及 `winner` 或失败 `reasonCode` 的裁决结果
 */
export function decide<T>(
  candidates: Rank<T>[],
  hasSignals: boolean,
): {
  reasonCode?: string
  score?: number
  featureScores?: number[]
  runnerUpGap?: number
  winner?: Rank<T>
} {
  // 单趟扫描找出得分最高（best）与次高（second）的候选，无需完整排序
  let best: Rank<T> | undefined, second: Rank<T> | undefined
  for (const next of candidates) {
    if (!best || next.score > best.score) {
      second = best
      best = next
    } else if (!second || second.score < next.score) second = next
  }
  if (!best) return { reasonCode: 'TARGET_MISSING' }
  const gap = best.score - (second?.score ?? 0)
  const diagnostics = { score: best.score, featureScores: best.featureScores, runnerUpGap: gap }
  if (best.score < minimum || (hasSignals && best.independent < 2)) {
    return { ...diagnostics, reasonCode: 'INSUFFICIENT_EVIDENCE' }
  }
  // 加上 Number.EPSILON 避免浮点表示误差（例如 1 - 0.85 = 0.15000000000000002 或 0.85 - 0.7 = 0.1499999999999999）把恰好达标的领先差误判为并列
  if (second && gap + Number.EPSILON < lead) return { ...diagnostics, reasonCode: 'AMBIGUOUS' }
  return { ...diagnostics, winner: best }
}
