import { matcher, createDOMAdapter, type FingerprintV1 } from '@re-anchor/matcher'
import { mountSnapshot, type Snapshot } from './snapshot'

type Spec = { fingerprint: FingerprintV1; snapshot?: Snapshot; mode?: 'verify' | 'css' }

function observedKey(el: Element, index: number) {
  const product = el.closest('[data-item]')?.getAttribute('data-item')
  if (product) return product
  if (el.closest('.address-card')) return 'address'
  return (
    el.getAttribute('data-key') ||
    el.id ||
    el.getAttribute('aria-label') ||
    el.textContent?.trim() ||
    'node-' + (index + 1)
  )
}

async function evaluateCase({ fingerprint, snapshot, mode }: Spec) {
  const fp = structuredClone(fingerprint)
  if (snapshot) mountSnapshot(snapshot, fp)
  const adapter = createDOMAdapter(document)
  const plan = matcher.compile(fp)
  const start = performance.now()
  let result = await matcher.query(plan, adapter, mode || 'verify')
  while (result.decision === 'waiting' && performance.now() - start < 1400) {
    await new Promise((r) => setTimeout(r, 40))
    result = await matcher.query(plan, adapter, mode || 'verify')
  }
  const actual = result.targets.map((ref, i) => {
    const el = adapter.resolve(ref)
    if (!el) throw Error('文档已变化')

    return observedKey(el, i)
  })
  return {
    actual,
    decision: result.decision,
    reason: result.reasonCode,
    source: result.source,
    durationMs: performance.now() - start,
    rawCount: result.verification?.rawCount,
    missingUnits: result.missingUnits,
  }
}
Object.defineProperty(window, 'runFixture', { value: evaluateCase })
