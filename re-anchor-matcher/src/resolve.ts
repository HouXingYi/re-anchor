import type { Decision, DomRoot, MatchResult, Mode, NodeRef, Plan, VerificationEvidence } from './types.js'
import { satisfies, visible, walkRoots } from './dom.js'
import { decide, rank, type Rank } from './scoring.js'
import type { RowCache } from './row-cache.js'

export function evaluate(plan: Plan, base: DomRoot, mode: Mode, epoch: string, revision: number,
  reference: (node: Element) => NodeRef, eventTarget?: Element, cache?: RowCache) {
  const start = performance.now()
  const { region, units, identity, target, verify } = plan.bundle
  const { root, roots, error, index } = walkRoots(plan, base)
  const result: MatchResult = {
    decision: 'waiting', source: 'none', targets: [], conflicts: [], missingUnits: [],
    sdkVersion: plan.sdkVersion, documentEpoch: epoch, contextRevision: revision, elapsedMs: 0
  }
  function end(decision: Decision, reasonCode?: string) {
    result.decision = decision
    if (reasonCode) result.reasonCode = reasonCode
    result.elapsedMs = performance.now() - start
    return { result, roots }
  }
  if (!root) {
    result.conflicts.push({ reasonCode: error!, rootHop: index })
    return end(error === 'AMBIGUOUS_ROOT' ? 'uncertain' : 'unavailable', error)
  }
  const evidence: VerificationEvidence = { rawCount: 0, unitCount: null, coveredUnits: [], excluded: [] }
  function exclude(reason: string) {
    const found = evidence.excluded.find(e => e.reason === reason)
    if (found) found.count++
    else evidence.excluded.push({ reason, count: 1 })
  }
  const raw = new Set<Element>()
  // A CSS-only preview is deliberately unfiltered. Normal verification retains
  // the raw count but publishes only candidates that pass all hard constraints.
  if (!eventTarget && !cache) {
    for (const css of target.css) for (const el of root.querySelectorAll(css)) raw.add(el)
  }
  evidence.rawCount = raw.size
  if (mode === 'css') {
    result.verification = evidence
    result.targets = Array.from(raw, reference)
    if (raw.size) result.source = 'direct'
    return raw.size ? end('matched') : end('mismatch', 'ZERO_MATCH')
  }

  let area: Element | DomRoot = root
  if (region) {
    const found = root.querySelectorAll(region.css)
    if (!found.length) return end('waiting', 'REGION_PENDING')
    if (found.length !== 1) return end('uncertain', 'AMBIGUOUS_REGION')
    area = found[0]
    if (verify.ready === 'regionVisible' && !visible(area)) return end('waiting', 'REGION_HIDDEN')
  }
  const doc = root.ownerDocument ?? root as Document
  if ((verify.ready === 'documentReady' && doc.readyState === 'loading') ||
      (verify.readyCss && !root.querySelector(verify.readyCss)) ||
      (area.nodeType === 1 && (area as Element).closest('[aria-busy="true"]')) ||
      area.querySelector('[aria-busy="true"]')) return end('waiting', 'NOT_READY')

  if (mode !== 'live') result.verification = evidence
  const rows = new Map<Element | DomRoot, string>()
  const reusable = cache?.enter(area) ? cache : undefined
  let complete = true
  if (units) {
    const keys = new Set<string>()
    const all = area.querySelectorAll(units.css)
    const eventRow = eventTarget?.closest(units.css)
    const expected = Number((area as Element).getAttribute?.('aria-rowcount'))
    if (expected < 0 || expected > all.length) complete = false
    for (const row of all) {
      if (units.must?.some(condition => !satisfies(row, condition, area))) continue
      const key = units.unitKey ? row.getAttribute(units.unitKey) : reference(row).token
      if (!key?.trim() || keys.has(key)) return end('uncertain', 'IDENTITY_UNPROVEN')
      keys.add(key)
      if (identity && key !== identity.expected) continue
      if (eventTarget && row !== eventRow) continue
      rows.set(row, key)
    }
    evidence.unitCount = rows.size
    if (!rows.size) {
      if (eventTarget) return end('mismatch', 'OUTSIDE_UNIT')
      if (!complete) return end('uncertain', 'COVERAGE_UNPROVEN')
      const empty = verify.emptyCss && area.querySelector(verify.emptyCss)
      if (identity && (keys.size || empty)) return end('mismatch', 'OBJECT_MISSING')
      if (empty && visible(empty) && verify.empty === 'requireEvidence' && !identity) return end('empty')
      return end('uncertain', 'COVERAGE_UNPROVEN')
    }
  } else {
    rows.set(area, '')
  }
  if (eventTarget) {
    for (const row of rows.keys()) {
      for (const css of target.css) for (const el of row.querySelectorAll(css)) raw.add(el)
    }
  }
  const scopeFor = (node: Element) => units ? node.closest(units.css) : area
  const direct = new Map<Element | DomRoot, Element[]>()
  for (const el of raw) {
    if (!area.contains(el)) { exclude('outsideRegion'); continue }
    const row = scopeFor(el)
    if (!row || !rows.has(row)) { exclude('outsideUnit'); continue }
    let bucket = direct.get(row)
    if (!bucket) direct.set(row, bucket = [])
    bucket.push(el)
  }

  const role = target.must.find(r => r.kind === 'role')
  const fallback = role?.kind === 'role' && role.equals === 'button'
    ? 'button,input,[role="button"]'
    : role?.kind === 'role' && role.equals === 'link' ? 'a,[role="link"]' : '*'
  let count = 0, ambiguous = false, fallbackUsed = false
  const budget = eventTarget ? 300 : 25000
  const multiple = target.cardinality === 'many'

  for (const [boundary, key] of rows) {
    const cached = reusable?.get(boundary as Element, key)
    if (cached) {
      if (cached.local) fallbackUsed = true
      result.targets.push(cached.ref)
      continue
    }
    const ranked: Rank<Element>[] = []
    const seen = new Set<Element>()
    function consider(el: Element, isDirect: boolean) {
      if (seen.has(el) || scopeFor(el) !== boundary) return
      seen.add(el)
      if (target.exclude.some(rule => satisfies(el, rule, area))) {
        if (isDirect) exclude('excluded')
        return
      }
      if (target.must.some(rule => !satisfies(el, rule, boundary))) {
        if (isDirect) exclude('requiredCondition')
        return
      }
      ranked.push(rank(el, isDirect, target.signals, signal => satisfies(el, signal, boundary)))
    }
    for (const el of direct.get(boundary) ?? []) consider(el, true)
    if (cache) {
      for (const css of target.css) for (const node of boundary.querySelectorAll(css)) consider(node, true)
    }
    // Never allow a weak alternative to win by renormalizing after a mismatch.
    // Search all eligible peers in this bounded row to retain the runner-up.
    if (target.signals.length && !multiple) {
      for (const candidate of boundary.querySelectorAll(fallback)) {
        if (++count > budget) return end('uncertain', 'BUDGET_EXCEEDED')
        consider(candidate, false)
      }
    }

    const winners: Rank<Element>[] = []
    const choices = multiple && ranked.length ? ranked.map(item => [item]) : [ranked]
    for (const choice of choices) {
      const { winner, reasonCode, ...why } = decide(choice, mode === 'step', target.signals.length > 0)
      if (winner) winners.push(winner)
      else if (reasonCode) {
        if (reasonCode === 'AMBIGUOUS') ambiguous = true
        if (key) result.missingUnits.push(key)
        if (result.conflicts.length < 100) result.conflicts.push({ reasonCode, unitRef: key || undefined, ...why })
      }
    }
    if (winners.length && key) evidence.coveredUnits.push(key)
    for (const winner of winners) {
      const ref = reference(winner.item)
      result.targets.push(ref)
      reusable?.store(boundary as Element, { key, ref, local: !winner.direct })
      if (!winner.direct) fallbackUsed = true
    }
  }
  result.source = !result.targets.length ? 'none' : fallbackUsed ? 'local' : 'direct'
  if (ambiguous) return end('uncertain', 'AMBIGUOUS')
  if (!complete) return end('uncertain', 'COVERAGE_UNPROVEN')
  if (result.conflicts.length) return end(mode === 'live' && !result.targets.length ? 'waiting' : 'mismatch', result.conflicts[0].reasonCode)
  return end('matched')
}
