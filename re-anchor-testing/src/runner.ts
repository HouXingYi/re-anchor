import './blind/score'
import {
  accessibleName,
  matcher,
  createDOMAdapter,
  visible,
  type FingerprintV1,
} from '@re-anchor/matcher'
import { mountSnapshot, renderFrozen, type Snapshot } from './snapshot'

type Spec = {
  fingerprint: FingerprintV1
  snapshot?: Snapshot
  highlight?: boolean
  mode?: 'verify' | 'css'
}

function observedKey(el: Element, index: number) {
  const product = el.closest('[data-item]')?.getAttribute('data-item')
  if (product) return product
  if (el.closest('.address-card')) return 'address'
  return el.getAttribute('data-key') || el.id || accessibleName(el) || 'node-' + (index + 1)
}

async function evaluateCase({ fingerprint, snapshot, mode, highlight }: Spec) {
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

    if (highlight && el instanceof HTMLElement) el.style.outline = '3px solid #3767ef'
    if (snapshot?.html) return el.getAttribute('data-ra-id') || 'unidentified-' + i
    // 静态现场以实际命中的模块标题作为业务标识，不能直接回填指纹内的期望值。
    const region = fp.region
    if (region?.heading && fp.target.cardinality === 'one' && el.matches(region.css)) {
      const title = [...el.querySelectorAll(region.heading.css)].find(visible)
      if (title?.textContent)
        return title.textContent.normalize('NFKC').trim().replace(/\s+/gu, ' ')
    }
    return observedKey(el, i)
  })
  return {
    actual,
    sdkVersion: result.sdkVersion,
    details: {
      signals: fp.target.signals.map(({ kind, weight }) => ({ kind, weight })),
      candidates:
        result.verification?.candidates?.slice(0, 32).map(({ ref, ...entry }, i) => {
          const node = adapter.resolve(ref)
          return {
            ...entry,
            key: node?.getAttribute('data-ra-id') || (node && observedKey(node, i)),
            label: node && accessibleName(node).slice(0, 100),
          }
        }) ?? [],
      conflicts: result.conflicts.slice(0, 20),
      missingUnits: result.missingUnits.slice(0, 50),
    },
    decision: result.decision,
    reason: result.reasonCode,
    source: result.source,
    durationMs: performance.now() - start,
    rawCount: result.verification?.rawCount,
    missingUnits: result.missingUnits,
  }
}
Object.defineProperty(window, 'runFixture', { value: evaluateCase })
Object.defineProperty(window, 'showFrozen', {
  value: (snapshot: Snapshot) => renderFrozen(snapshot, true),
})

// Only the isolated lab installs these handlers. No script from a captured page runs here.
const marked = new Map<string, Element>()
function markFrozen(snapshot: Snapshot) {
  renderFrozen(snapshot)
  marked.clear()
  function toggle(node: Element) {
    const key = node.getAttribute('data-ra-id')
    if (!key || !(node instanceof HTMLElement || node instanceof SVGElement)) return
    if (marked.delete(key)) {
      node.style.removeProperty('outline')
      return
    }
    marked.set(key, node)
    node.style.setProperty('outline', '3px solid #f97316', 'important')
  }
  const selected = new Set(snapshot.expected)
  for (const node of document.querySelectorAll('[data-ra-id]')) {
    if (selected.has(node.getAttribute('data-ra-id')!)) toggle(node)
  }
  marked.values().next().value?.scrollIntoView({ block: 'center' })
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 || !(e.target instanceof Element)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      const control = e.target.closest('button,a,input,select,textarea,[role=button],[role=link]')
      const node = control?.hasAttribute('data-ra-id') ? control : e.target.closest('[data-ra-id]')
      if (node) toggle(node)
    },
    true,
  )
}
Object.defineProperty(window, 'markFrozen', { value: markFrozen })
Object.defineProperty(window, 'readMarked', { value: () => Array.from(marked.keys()) })
