import { candidateSearch, querySelectors } from './candidates.js'
import { visible, walkRoots } from './dom.js'
import { resolveArea, resolveUnits } from './scope.js'
import { decide, type Rank } from './scoring.js'
import { conditionMatches } from './selection.js'
import { resolveLayoutGroup } from './layout.js'
import { isExcludedPopupSurface, isPopupPanel, locatePopup, popupBounds } from './popup.js'
import type { RowCache } from './row-cache.js'
import type {
  Decision,
  DomRoot,
  MatchResult,
  Mode,
  NodeRef,
  Plan,
  VerificationEvidence,
} from './types.js'

const EVENT_SEARCH_LIMIT = 300
const QUERY_SEARCH_LIMIT = 25_000
const MAX_CONFLICTS = 100

export type Evaluation = {
  plan: Plan
  base: DomRoot
  mode: Mode
  epoch: string
  revision: number
  reference: (node: Element) => NodeRef
  eventTarget?: Element
  cache?: RowCache
}

function decideRow(
  ranked: Rank<Element>[],
  key: string,
  { plan, mode, reference }: Evaluation,
  result: MatchResult,
) {
  const { target } = plan.bundle
  // many 单独核对每个命中。空行仍需执行一次判断，以保留 TARGET_MISSING。
  const groups =
    target.cardinality === 'many' && ranked.length ? ranked.map((item) => [item]) : [ranked]
  const winners: Rank<Element>[] = []
  let ambiguous = false
  for (const group of groups) {
    const { winner, reasonCode, ...diagnostics } = decide(group, target.signals.length > 0)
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
  function finish(decision: Decision, reasonCode?: string) {
    result.decision = decision
    if (reasonCode) result.reasonCode = reasonCode
    result.elapsedMs = performance.now() - start
    return { result, roots, popupSources }
  }
  if (!root) {
    result.conflicts.push({ reasonCode: error!, rootHop: index })
    return finish(error === 'AMBIGUOUS_ROOT' ? 'uncertain' : 'unavailable', error)
  }

  const popup = plan.bundle.target.popup
  let popupPanel: Element | undefined
  if (popup) {
    const { trigger, panel, container, reason } = locatePopup(root, popup, plan.bundle.region!.css)
    if (trigger) popupSources.push(trigger)
    if (panel) popupSources.push(panel)
    if (container) popupSources.push(container)
    if (reason) return finish(reason === 'POPUP_CLOSED' ? 'waiting' : 'uncertain', reason)
    if (trigger && isExcludedPopupSurface(trigger)) return finish('uncertain', 'POPUP_UNSAFE')
    if (!panel || !visible(panel) || (panel.ownerDocument.defaultView && !popupBounds(panel)))
      return finish('waiting', 'POPUP_CLOSED')
    if (!isPopupPanel(panel)) return finish('uncertain', 'POPUP_UNSAFE')
    popupPanel = panel
  }
  const selectors = plan.bundle.target.css
  const raw = eventTarget || cache ? undefined : querySelectors(popupPanel ?? root, selectors)
  if (raw && popupPanel && selectors.some((selector) => popupPanel!.matches(selector)))
    raw.add(popupPanel)
  const evidence: VerificationEvidence = {
    rawCount: raw?.size ?? 0,
    unitCount: null,
    coveredUnits: [],
    excluded: [],
  }
  if (mode === 'css' && raw) {
    result.verification = evidence
    result.targets = Array.from(raw, reference)
    if (raw.size) result.source = 'direct'
    return raw.size ? finish('matched') : finish('mismatch', 'ZERO_MATCH')
  }

  const areaResult = resolveArea(root, plan.bundle, mode === 'live', popupPanel)
  if ('decision' in areaResult) return finish(areaResult.decision, areaResult.reasonCode)
  const { area } = areaResult
  if (mode !== 'live') result.verification = evidence
  const layout = plan.bundle.target.layoutGroup
  const take = plan.bundle.target.take
  const members = layout && resolveLayoutGroup(area as Element, layout)
  if (layout && !members) return finish('mismatch', 'LAYOUT_CHANGED')
  const reusable = cache?.enter(area) ? cache : undefined
  // A click on the third row must be checked against the same first rows as a full query.
  const units = resolveUnits(area, plan.bundle, evidence, reference, take ? undefined : eventTarget)
  if ('decision' in units) return finish(units.decision, units.reasonCode)

  const budget = eventTarget ? EVENT_SEARCH_LIMIT : QUERY_SEARCH_LIMIT
  // 先缩小到相邻网格，再逐张核对 CSS 和硬条件。不能只拦住剩下几张。
  const candidates = members
    ? new Set(
        members.filter((el) =>
          raw ? raw.has(el) : plan.bundle.target.css.some((css) => el.matches(css)),
        ),
      )
    : raw
  const rankRow = candidateSearch(plan.bundle, area, units.rows, candidates, evidence, budget)
  let ambiguous = false
  let fallbackUsed = false
  for (const [boundary, key] of units.rows) {
    const cached = reusable?.get(boundary, key)
    if (cached) {
      fallbackUsed ||= cached.local
      result.targets.push(cached.ref)
      continue
    }

    let ranked = rankRow(boundary)
    if (!ranked) return finish('uncertain', 'BUDGET_EXCEEDED')
    const { bundle } = plan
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
      ranked = ranked.filter(({ item }) =>
        conditionMatches(
          item.closest('tr,li,article,[role=row],[role=listitem]') ?? item.parentElement ?? item,
          bundle.condition!,
        ),
      )
      if (!ranked.length) return finish('empty', 'NO_ELIGIBLE_ITEMS')
    }
    const row = decideRow(ranked, key, input, result)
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

  if (
    take &&
    (ambiguous || !units.complete || result.conflicts.length || result.targets.length !== take)
  ) {
    result.targets = []
    if (ambiguous) return finish('uncertain', 'AMBIGUOUS')
    if (!units.complete) return finish('uncertain', 'COVERAGE_UNPROVEN')
    return finish('mismatch', result.conflicts[0]?.reasonCode ?? 'TARGET_MISSING')
  }
  if (result.targets.length) result.source = fallbackUsed ? 'local' : 'direct'
  if (ambiguous) return finish('uncertain', 'AMBIGUOUS')
  if (!units.complete) return finish('uncertain', 'COVERAGE_UNPROVEN')
  if (result.conflicts.length) {
    const waiting = mode === 'live' && !result.targets.length
    return finish(waiting ? 'waiting' : 'mismatch', result.conflicts[0].reasonCode)
  }
  return finish('matched')
}
