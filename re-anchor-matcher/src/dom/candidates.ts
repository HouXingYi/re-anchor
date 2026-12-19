/**
 * @fileoverview L0 直接命中与 L1 局部恢复候选搜索引擎。
 *
 * 本文件职责：
 * - `querySelectors`：合并执行目标的多个 CSS 选择器并去重返回原始命中集合。
 * - `candidateSearch`：为单次评估构建行内候选分组索引与 `rankRow` 搜索闭包：
 *   - 统计越界（`outsideRegion` / `outsideUnit`）、硬排除（`excluded`）与硬条件未满足
 *     （`requiredCondition`）的直接命中数量；
 *   - 执行 L0 直接 CSS 命中核验；
 *   - 当规则配置了软信号且为非 `many` / 非悬浮规则时，在同边界内启动 L1 局部竞争者扫描
 *     （利用 `fallbackSelector` 提前剪枝，并受 `budget` 上限保护），确保样式漂移时能恢复，
 *     同时也避免忽略同边界内隐藏的近似并列竞争者。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `src/core/resolve.ts` 调用。
 * - 下游：调用 `src/dom/dom.ts`（`createCandidateMatcher` 执行特征断言）和
 *   `src/core/scoring.ts`（`rank` 计算候选归一化得分与独立证据数）。
 */

import { createCandidateMatcher } from './dom.js'
import { rank, type Rank } from '../core/scoring.js'
import type { Boundary, UnitMap } from './scope.js'
import type { FingerprintV1, VerificationEvidence } from '../types.js'

/**
 * 在指定根边界内依次运行多条 CSS 选择器，合并去重后返回所有命中的元素集合。
 *
 * @param root 查询根节点或容器元素
 * @param selectors CSS 选择器数组
 * @returns 去重后的匹配元素 `Set`
 */
export function querySelectors(root: Boundary, selectors: string[]) {
  const found = new Set<Element>()
  for (const css of selectors) {
    for (const element of root.querySelectorAll(css)) found.add(element)
  }
  return found
}

/**
 * 为 L1 局部恢复扫描推导前置剪枝 CSS 选择器。
 *
 * 优化原因：
 * 1. 若硬条件包含不带 `:scope` 的 `self` 选择器，所有合法候选必先满足该选择器，直接用它缩小扫描范围，
 *    避免在数百个链接的大型页面上耗尽预算；
 * 2. 若硬条件要求 `role: 'button'` 或 `role: 'link'`，仅先筛选可能具有对应原生/显式角色的标签或属性，
 *    具体原生语义与多值 `role`（如 `role="button checkbox"`）仍由后续 `getRole` 最终裁定。
 */
function fallbackSelector(target: FingerprintV1['target']) {
  const self = target.must.find((rule) => rule.kind === 'self')
  if (self?.kind === 'self' && !self.css.includes(':scope')) return self.css
  const role = target.must.find((rule) => rule.kind === 'role')
  if (role?.kind === 'role' && role.equals === 'button')
    return 'button,input,summary,[role~="button"]'
  if (role?.kind === 'role' && role.equals === 'link') return 'a,area,[role~="link"]'
  return '*'
}

/**
 * 构建单次评估共享的候选分桶器与按行搜索打分函数 `rankRow`。
 *
 * 设计分工：
 * 每次查询只建立一次行索引、单轮 `label[for]` 特征匹配器与总搜索预算；
 * 事件捕获与带缓存观察器传入 `raw = undefined` 以按需局部读取行内 CSS，
 * 完整核验预览则传入全量 `raw` 命中，从而在 `evidence.excluded` 中准确报告区域外/行外的冗余命中数。
 *
 * @param fingerprint 编译计划中的指纹配置
 * @param area 已确认的业务区域边界
 * @param rows 待核验的目标行单元映射表
 * @param raw 可选：预先收集的原始 CSS 命中集合（或布局组裁剪后的目标集合）
 * @param evidence 核验证据对象（原地累加各类排除原因计数）
 * @param budget 本次查询允许 L1 扫描访问的最大候选总数（超限后 `rankRow` 返回 `undefined`）
 * @returns 逐行执行候选过滤与打分的 `rankRow(boundary)` 函数
 */
export function candidateSearch(
  { target, units }: FingerprintV1,
  area: Boundary,
  rows: UnitMap,
  raw: Set<Element> | undefined,
  evidence: VerificationEvidence,
  budget: number,
) {
  const direct = new Map<Boundary, Element[]>()
  const satisfies = createCandidateMatcher()
  const fallback = fallbackSelector(target)
  const rowOf = (el: Element) => (units ? el.closest(units.css) : area)

  /** 累加某类直接命中的排除原因计数 */
  function exclude(reason: string) {
    const found = evidence.excluded.find((entry) => entry.reason === reason)
    if (found) found.count++
    else evidence.excluded.push({ reason, count: 1 })
  }

  // 将预先获取的原始 CSS 命中按归属行分桶，同时统计落在区域外或非目标行内的排除数量
  for (const el of raw ?? []) {
    if (!area.contains(el)) {
      exclude('outsideRegion')
      continue
    }
    const row = rowOf(el)
    if (!row || !rows.has(row)) {
      exclude('outsideUnit')
      continue
    }
    const bucket = direct.get(row)
    if (bucket) bucket.push(el)
    else direct.set(row, [el])
  }

  /**
   * 收集并打分单个边界（行或区域）内的全部有效候选。
   * 返回 `undefined` 表示 L1 局部扫描耗尽了 `budget` 预算，调用方应中止并报 `BUDGET_EXCEEDED`。
   */
  return function rankRow(boundary: Boundary): Rank<Element>[] | undefined {
    const ranked: Rank<Element>[] = []
    const seen = new Set<Element>()

    /** 对单个候选依次检查归属行、排除规则与硬条件，通过后计分入队 */
    function consider(el: Element, isDirect: boolean) {
      // 防止重复评估同一节点，并阻止嵌套行中的内层元素串行归属到外层行
      if (seen.has(el) || rowOf(el) !== boundary) return
      seen.add(el)
      // 排除条件以整个业务区域 `area` 为祖先/兄弟边界，确保列表或卡片级排除条件生效
      if (target.exclude.some((rule) => satisfies(el, rule, area))) {
        if (isDirect) exclude('excluded')
        return
      }
      // 硬条件与软特征均严格限定在当前行边界 `boundary` 内求值
      if (target.must.some((rule) => !satisfies(el, rule, boundary))) {
        if (isDirect) exclude('requiredCondition')
        return
      }
      ranked.push(rank(el, isDirect, target.signals, (signal) => satisfies(el, signal, boundary)))
    }

    // L0：先处理直接 CSS 命中
    if (raw) {
      for (const el of direct.get(boundary) ?? []) consider(el, true)
    } else {
      for (const css of target.css) {
        // `querySelectorAll` 不会匹配查询根自身。当整块模块或卡片单元既是 `boundary`（`region` 或 `units` 行节点）
        // 又是 `target` 时，同步事件路径和局部查询也必须额外检查 `boundary` 自身，保证与全量预览一致。
        if (
          boundary.nodeType === 1 &&
          !css.includes(':scope') &&
          (boundary as Element).matches(css)
        )
          consider(boundary as Element, true)
        for (const el of boundary.querySelectorAll(css)) consider(el, true)
      }
    }

    // L1：只要配置了软特征（且非 `many` 集合 / 非悬浮规则），即便 L0 直接 CSS 命中唯一，
    // 仍必须扫描同边界内的同类竞争者，既支持 CSS 样式漂移恢复，也能发现同分/近似并列冲突。
    if (target.signals.length && target.cardinality !== 'many' && !target.popup) {
      if (boundary.nodeType === 1 && (boundary as Element).matches(fallback)) {
        if (--budget < 0) return undefined
        consider(boundary as Element, false)
      }
      for (const candidate of boundary.querySelectorAll(fallback)) {
        if (--budget < 0) return undefined
        consider(candidate, false)
      }
    }
    return ranked
  }
}
