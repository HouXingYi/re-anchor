/**
 * @fileoverview 单次匹配评估主调度器（Core Match Evaluator）。
 *
 * 本文件职责：
 * - 串联从文档根遍历到最终决策输出的完整评估流水线（`evaluate`）：
 *   1. 穿透 `scope.roots`（Open Shadow Root / 同源 iframe）并校验 URL 作用域；
 *   2. 若为悬浮面板规则，先执行面板关系定位、可视裁剪边界检查与安全面守卫；
 *   3. 处理纯 `css` 模式短路输出；
 *   4. 解析业务区域（`resolveArea`）、布局网格成员（`resolveLayoutGroup`）与行单元集合（`resolveUnits`）；
 *   5. 按行（可命中观察器行缓存）执行 L0/L1 候选搜索、应用无行模式的 `take`/`position`/`condition`
 *      筛选，并由 `decideRow` 完成打分裁决与冲突记录；
 *   6. 统一汇总 `source`、`decision` 与 `reasonCode`（含 `take` 完整性回滚守卫）。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：被 `src/dom/adapter.ts`（`query` 与 `checkTarget`）及 `src/core/observe.ts`（`scan`）调用。
 * - 下游：协调调用 `src/dom/dom.ts`、`src/dom/scope.ts`、`src/dom/candidates.ts`、`src/dom/selection.ts`、
 *   `src/dom/row-cache.ts`、`src/matchers/layout.ts`、`src/matchers/popup.ts` 与 `src/core/scoring.ts`。
 */

import { candidateSearch, querySelectors } from '../dom/candidates.js'
import { normalized, visible, walkRoots } from '../dom/dom.js'
import { resolveArea, resolveUnits } from '../dom/scope.js'
import { decide, type Rank } from './scoring.js'
import { conditionMatches } from '../dom/selection.js'
import { resolveLayoutGroup } from '../matchers/layout.js'
import {
  isExcludedPopupSurface,
  isPopupPanel,
  locatePopup,
  popupBounds,
} from '../matchers/popup.js'
import type { RowCache } from '../dom/row-cache.js'
import type {
  Decision,
  DomRoot,
  MatchResult,
  Mode,
  NodeRef,
  Plan,
  SelectorRuleV2,
  VerificationEvidence,
} from '../types.js'

/** 事件捕获阶段同步复核的 L1 候选扫描预算上限（严格控时以保证首击拦截低延迟） */
const EVENT_SEARCH_LIMIT = 300

/** 常规查询与观察器扫描的 L1 候选搜索预算上限（防止超大型 DOM 引发卡顿） */
const QUERY_SEARCH_LIMIT = 25_000

/** 诊断结果中 `conflicts` 与 `verification.candidates` 的最大保留条数 */
const MAX_CONFLICTS = 100

/**
 * 单次 `evaluate` 评估所需的运行上下文参数。
 */
export type Evaluation = {
  /** 已编译的不可变执行计划 */
  plan: Plan
  /** 评估起始文档根（通常为顶层 `Document` 或指定 `ShadowRoot`） */
  base: DomRoot
  /** 执行模式：`live` / `verify` / `css` */
  mode: Mode
  /** 适配器所属文档代次标识 */
  epoch: string
  /** 当前评估上下文修订号 */
  revision: number
  /** 为命中元素签发或复用稳定 `NodeRef` 的工厂函数 */
  reference: (node: Element) => NodeRef
  /** 仅事件同步复核时传入：事件路径上的首个元素节点 */
  eventTarget?: Element
  /** 仅持续观察器传入：行级增量缓存实例（单次查询和事件复核绝不传入） */
  cache?: RowCache
}

/**
 * 对单个行单元（或整体区域边界）内的已打分候选执行分组裁决，并回填验证明细与冲突记录。
 *
 * @param ranked 当前边界内通过排除与硬条件的打分候选列表
 * @param key 当前行单元的业务键（无行定义时为空字符串）
 * @param evaluation 评估上下文
 * @param result 正在装配的匹配结果对象（原地写入 `verification.candidates`、`missingUnits` 与 `conflicts`）
 * @returns 本边界内的胜出候选列表及是否出现歧义并列标记
 */
function decideRow(
  ranked: Rank<Element>[],
  key: string,
  { plan, mode, reference }: Evaluation,
  result: MatchResult,
) {
  if (plan.bundle.schemaVersion !== 1) return { winners: [], ambiguous: false }
  const { target } = plan.bundle
  // `many` 模式逐一独立核对每个候选（彼此不构成竞争并列）；
  // 若列表为空仍需包装为 `[[]]` 执行一次 `decide`，以记录 `TARGET_MISSING` 诊断。
  const groups =
    target.cardinality === 'many' && ranked.length ? ranked.map((item) => [item]) : [ranked]
  const winners: Rank<Element>[] = []
  let ambiguous = false
  for (const group of groups) {
    const { winner, reasonCode, ...diagnostics } = decide(group, target.signals.length > 0)
    // 仅在 `verify` 模式下记录候选明细，且受 `MAX_CONFLICTS` 上限保护
    if (mode === 'verify' && result.verification) {
      const details = (result.verification.candidates ??= [])
      for (const candidate of group) {
        if (details.length >= MAX_CONFLICTS) break
        const { item, ...scores } = candidate
        details.push({ ...scores, ref: reference(item), winner: candidate === winner })
      }
    }
    if (winner) {
      winners.push(winner)
    } else if (reasonCode) {
      if (reasonCode === 'AMBIGUOUS') ambiguous = true
      if (key) result.missingUnits.push(key)
      if (result.conflicts.length < MAX_CONFLICTS) {
        result.conflicts.push({ reasonCode, unitRef: key || undefined, ...diagnostics })
      }
    }
  }
  return { winners, ambiguous }
}

/**
 * 执行一次完整的匹配评估并返回结果、途经的文档根链以及悬浮锚点元素集合。
 *
 * 返回的 `roots` 和 `popupSources` 专供观察器（`observePlan`）动态挂载或清理
 * `MutationObserver` 与悬停/焦点事件监听器。
 *
 * @param input 评估上下文参数
 * @returns 包含 `result`（匹配报告）、`roots`（已遍历的根链）与 `popupSources`（悬浮相关节点）的对象
 */
/** 极简安全红线：禁止将整页根（html/body）或密码输入框纳入 CSS 屏蔽目标。 */
function isSafeCssTarget(el: Element) {
  if (el.matches('html,body,input[type=password]')) return false
  if (el.querySelector('input[type=password]')) return false
  return true
}

/** 评估 v2 版 CSS-First 规则：主选择器直查 -> 可选备用选择器兜底 -> 安全与可见性过滤 -> 可选文本过滤。 */
function evaluateCssRule(
  bundle: SelectorRuleV2,
  root: DomRoot,
  reference: (node: Element) => NodeRef,
  result: MatchResult,
  mode: Mode,
) {
  let raw = Array.from(root.querySelectorAll(bundle.selector))
  if (!raw.length && bundle.fallbackSelectors?.length) {
    for (const fallback of bundle.fallbackSelectors) {
      const found = Array.from(root.querySelectorAll(fallback))
      if (found.length) {
        raw = found
        break
      }
    }
  }
  const safeVisible = raw.filter((el) => isSafeCssTarget(el) && visible(el))
  const filter = bundle.textFilter
  const matched = filter
    ? safeVisible.filter((el) => {
        // 优先取浏览器真实可见文本（innerText），避免把容器内未展开的隐藏下拉菜单文本误算进 textFilter
        const rawText =
          typeof (el as HTMLElement).innerText === 'string'
            ? (el as HTMLElement).innerText
            : el.textContent || ''
        const actual = normalized(rawText)
        const expected = normalized(filter.value)
        if (filter.op === 'contains') return actual.includes(expected)
        if (filter.op === 'equals') return actual === expected
        return !actual.includes(expected)
      })
    : safeVisible
  if (mode !== 'live') {
    result.verification = {
      rawCount: raw.length,
      unitCount: null,
      coveredUnits: [],
      excluded: [],
    }
  }
  if (matched.length) {
    result.targets = matched.map(reference)
    result.source = 'direct'
    return { decision: 'matched' as const }
  }
  return { decision: 'waiting' as const, reasonCode: 'ZERO_MATCH' }
}

export function evaluate(input: Evaluation) {
  const start = performance.now()
  const { plan, base, mode, epoch, revision, reference, eventTarget, cache } = input
  const { root, roots, error, index } = walkRoots(plan, base)
  const popupSources: Element[] = []
  const result: MatchResult = {
    decision: 'waiting',
    source: 'none',
    targets: [],
    conflicts: [],
    missingUnits: [],
    sdkVersion: plan.sdkVersion,
    documentEpoch: epoch,
    contextRevision: revision,
    elapsedMs: 0,
  }

  /** 收尾辅助函数：写入最终裁决、原因码与总耗时 */
  function finish(decision: Decision, reasonCode?: string) {
    result.decision = decision
    if (reasonCode) result.reasonCode = reasonCode
    result.elapsedMs = performance.now() - start
    return { result, roots, popupSources }
  }

  // 步骤 1：作用域或跨根失败时直接中止；宿主多重命中判 `uncertain`，不可进入/越界判 `unavailable`
  if (!root) {
    result.conflicts.push({ reasonCode: error!, rootHop: index })
    return finish(error === 'AMBIGUOUS_ROOT' ? 'uncertain' : 'unavailable', error)
  }

  // 步骤 1b：v2 CSS-First 极简匹配路径（querySelectorAll + 可选备用选择器 + 可选文本过滤）
  if (plan.bundle.schemaVersion === 2) {
    const outcome = evaluateCssRule(plan.bundle, root, reference, result, mode)
    return finish(outcome.decision, outcome.reasonCode)
  }
  const fp = plan.bundle

  // 步骤 2：悬浮面板前置定位与安全面校验（即使面板尚未打开也要收集 trigger/container 供观察器监听）
  const popup = fp.target.popup
  let popupPanel: Element | undefined
  if (popup) {
    const { trigger, panel, container, reason } = locatePopup(root, popup, fp.region!.css)
    if (trigger) popupSources.push(trigger)
    if (panel) popupSources.push(panel)
    if (container) popupSources.push(container)
    // 面板尚未挂载归入 `waiting` 等待打开；锚点变更或多重冲突归入 `uncertain` 暂停生效
    if (reason) return finish(reason === 'POPUP_CLOSED' ? 'waiting' : 'uncertain', reason)
    if (trigger && isExcludedPopupSurface(trigger)) return finish('uncertain', 'POPUP_UNSAFE')
    // 存在视口环境时还需确认经过滚动容器裁剪后仍有正面积可见区域，否则按关闭处理
    if (!panel || !visible(panel) || (panel.ownerDocument.defaultView && !popupBounds(panel)))
      return finish('waiting', 'POPUP_CLOSED')
    if (!isPopupPanel(panel)) return finish('uncertain', 'POPUP_UNSAFE')
    popupPanel = panel
  }

  // 步骤 3：按需收集原始 CSS 直接命中（事件复核与带缓存观察器跳过全局扫描，改为按行懒查询以降低开销）
  const selectors = fp.target.css
  const raw = eventTarget || cache ? undefined : querySelectors(popupPanel ?? root, selectors)
  // `querySelectorAll` 不会包含查询根节点本身；当悬浮面板自身同时是目标时须手动补录
  if (raw && popupPanel && selectors.some((selector) => popupPanel!.matches(selector)))
    raw.add(popupPanel)
  const evidence: VerificationEvidence = {
    rawCount: raw?.size ?? 0,
    unitCount: null,
    coveredUnits: [],
    excluded: [],
  }
  // `css` 模式仅报告原始选择器命中，用于对比严格核验与原始 CSS 的差异
  if (mode === 'css' && raw) {
    result.verification = evidence
    result.targets = Array.from(raw, reference)
    if (raw.size) result.source = 'direct'
    return raw.size ? finish('matched') : finish('mismatch', 'ZERO_MATCH')
  }

  // 步骤 4：解析业务区域与页面就绪状态
  const areaResult = resolveArea(root, fp, mode === 'live', popupPanel)
  if ('decision' in areaResult) return finish(areaResult.decision, areaResult.reasonCode)
  const { area } = areaResult
  if (mode !== 'live') result.verification = evidence

  // 步骤 5：若声明了相邻矩形网格布局组，验证网格几何结构并锁定目标卡位元素集合
  const layout = fp.target.layoutGroup
  const take = fp.target.take
  const members = layout && resolveLayoutGroup(area as Element, layout)
  if (layout && !members) return finish('mismatch', 'LAYOUT_CHANGED')

  // 步骤 6：检查区域是否允许启用行缓存，并枚举应覆盖的行单元集合
  const reusable = cache?.enter(area) ? cache : undefined
  // 带 `take` 时不按点击行提前截断：点击第三行必须与全量查询一样对比前 `take` 行，防止绕过顺序约束
  const units = resolveUnits(area, fp, evidence, reference, take ? undefined : eventTarget)
  if ('decision' in units) return finish(units.decision, units.reasonCode)

  // 步骤 7：构建行内候选搜索器（布局组场景先收敛到网格目标卡位，再逐张核对 CSS 与硬条件，避免只拦住残余卡片）
  const budget = eventTarget ? EVENT_SEARCH_LIMIT : QUERY_SEARCH_LIMIT
  const candidates = members
    ? new Set(
        members.filter((el) => (raw ? raw.has(el) : fp.target.css.some((css) => el.matches(css)))),
      )
    : raw
  const rankRow = candidateSearch(fp, area, units.rows, candidates, evidence, budget)

  // 步骤 8：逐行（或对整体区域）执行候选打分、无行模式裁剪与裁决
  let ambiguous = false
  let fallbackUsed = false
  for (const [boundary, key] of units.rows) {
    // 命中有效行缓存时直接复用上次证明的目标引用，跳过本行 DOM 遍历与打分
    const cached = reusable?.get(boundary, key)
    if (cached) {
      fallbackUsed ||= cached.local
      result.targets.push(cached.ref)
      continue
    }

    let ranked = rankRow(boundary)
    // 搜索预算耗尽时立即停止并报 `uncertain`，拒绝在不完整搜索下猜测结果
    if (!ranked) return finish('uncertain', 'BUDGET_EXCEEDED')
    const { bundle } = plan
    // 无 `units` 时的 `take` / `position` / `condition` 筛选直接作用在按文档顺序排列的候选集合上
    if (!bundle.units && take)
      ranked = ranked
        .sort((a, b) => (a.item.compareDocumentPosition(b.item) & 4 ? -1 : 1))
        .slice(0, take)
    if (!bundle.units && bundle.mode === 'position') {
      ranked = ranked
        .sort((a, b) => (a.item.compareDocumentPosition(b.item) & 4 ? -1 : 1))
        .slice(bundle.position! - 1, bundle.position!)
    }
    if (!bundle.units && bundle.mode === 'condition') {
      // 未定义行选择器时，优先回溯到候选最近的行/列表项语义容器，再退化为直接父元素或自身
      ranked = ranked.filter(({ item }) =>
        conditionMatches(
          item.closest('tr,li,article,[role=row],[role=listitem]') ?? item.parentElement ?? item,
          bundle.condition!,
        ),
      )
      if (!ranked.length) return finish('empty', 'NO_ELIGIBLE_ITEMS')
    }

    const row = decideRow(ranked, key, input, result)
    // 布局组要求每一个期望卡位都通过核验，任意卡位缺失即视为布局发生变化
    if (members && row.winners.length !== members.length)
      return finish('mismatch', 'LAYOUT_CHANGED')
    ambiguous ||= row.ambiguous
    if (row.winners.length && key) evidence.coveredUnits.push(key)
    for (const winner of row.winners) {
      const ref = reference(winner.item)
      result.targets.push(ref)
      reusable?.store(boundary, { key, ref, local: !winner.direct })
      fallbackUsed ||= !winner.direct
    }
  }

  // 步骤 9：`take` 全有或全无守卫——前 N 项中若出现任意缺失、冲突、歧义或覆盖未证明，整体清空目标并中止
  if (
    take &&
    (ambiguous || !units.complete || result.conflicts.length || result.targets.length !== take)
  ) {
    result.targets = []
    if (ambiguous) return finish('uncertain', 'AMBIGUOUS')
    if (!units.complete) return finish('uncertain', 'COVERAGE_UNPROVEN')
    return finish('mismatch', result.conflicts[0]?.reasonCode ?? 'TARGET_MISSING')
  }

  // 步骤 10：按严重度优先级汇总最终 `source` 与 `decision`
  if (result.targets.length) result.source = fallbackUsed ? 'local' : 'direct'
  if (ambiguous) return finish('uncertain', 'AMBIGUOUS')
  if (!units.complete) return finish('uncertain', 'COVERAGE_UNPROVEN')
  if (result.conflicts.length) {
    // 实时模式且尚未命中任何目标时归入 `waiting`（等待页面继续渲染），核验或局部缺失则判 `mismatch`
    const waiting = mode === 'live' && !result.targets.length
    return finish(waiting ? 'waiting' : 'mismatch', result.conflicts[0].reasonCode)
  }
  return finish('matched')
}
