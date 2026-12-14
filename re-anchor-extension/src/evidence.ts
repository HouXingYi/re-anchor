import {
  accessibleName,
  compile,
  sdkVersion,
  type FingerprintV1,
  type LocalRootAdapter,
  type MatchResult,
} from '@re-anchor/matcher'
import { localRoot } from './anchors'
import { isSensitive, safeText } from './controls'

export interface SnapshotNode {
  tag: string
  attrs: Record<string, string>
  text?: string
  children: SnapshotNode[]
}
const unsafeTag =
  /^(script|link|base|style|iframe|frame|object|embed|template|meta|noscript|canvas|audio|video|source|svg|math|textarea)$/i
const allowedAttribute =
  /^(id|class|role|type|disabled|hidden|aria-(?:label|disabled|busy|expanded|selected|hidden|rowcount)|data-(?:act|action|op|testid|test|item|order|package|key|row|id|empty|sku|command))$/
const budget = 512 * 1024
const encoder = new TextEncoder()

/** Keep an inert, bounded tree. Never send innerHTML, attributes containing
 * URLs, events, input values or instructions for fetching external resources. */
export function snapshot(fingerprint: FingerprintV1) {
  const plan = compile(fingerprint)
  const root = localRoot(plan.bundle.scope)
  const css = plan.bundle.region?.css
  const hits = css
    ? root.querySelectorAll(css)
    : root.querySelectorAll(plan.bundle.target.css.join(','))
  if (!hits.length || (css && hits.length !== 1)) throw Error('REGION_UNAVAILABLE')
  const area = css ? hits[0] : (hits[0].parentElement ?? hits[0])
  let count = 0,
    remaining = budget,
    truncated = false
  function visit(node: Element, depth: number): SnapshotNode | undefined {
    if (
      unsafeTag.test(node.localName) ||
      isSensitive(node) ||
      node.matches('[contenteditable],[aria-live]')
    )
      return
    if (depth > 40 || count >= 2000 || remaining < 64) {
      truncated = true
      return
    }
    const attrs: Record<string, string> = {}
    for (const entry of node.attributes) {
      if (
        allowedAttribute.test(entry.name) &&
        entry.value.length <= 160 &&
        !/https?:|javascript:|data:|[<>]/i.test(entry.value)
      ) {
        attrs[entry.name] = safeText(entry.value)
      }
    }
    const out: SnapshotNode = { tag: node.localName, attrs, children: [] }
    const text = safeText(
      Array.from(node.childNodes)
        .filter((child) => child.nodeType === 3)
        .map((child) => child.textContent)
        .join(' '),
    )
    if (text && !node.matches('input,select,option')) out.text = text
    remaining -= encoder.encode(JSON.stringify(out)).length + 1
    if (remaining < 0) {
      truncated = true
      return
    }
    count++
    for (const child of node.children) {
      const serialized = visit(child, depth + 1)
      if (serialized) out.children.push(serialized)
      if (truncated) break
    }
    return out
  }
  const tree = visit(area, 0)
  if (!tree) throw Error('UNSAFE_REGION')
  return { tree, truncated, count, sdkVersion }
}

export function describe(
  result: MatchResult,
  adapter: LocalRootAdapter,
  fingerprint: FingerprintV1,
) {
  const labels: string[] = [],
    items: string[] = [],
    nodes: Element[] = []
  const units = fingerprint.units
  for (const ref of result.targets) {
    const el = adapter.resolve(ref)
    if (!el) continue
    const label = isSensitive(el) ? '[脱敏]' : safeText(accessibleName(el)) || el.localName
    const key = units?.unitKey && el.closest(units.css)?.getAttribute(units.unitKey)
    labels.push(label)
    items.push(key || label)
    nodes.push(el)
  }
  const report = {
    ...result,
    labels,
    items,
    count: result.targets.length,
    rawCount: result.verification?.rawCount ?? 0,
  }
  return { report, nodes }
}
