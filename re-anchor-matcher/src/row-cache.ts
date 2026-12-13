import type { DomRoot, NodeRef, Plan } from './types.js'

type Hit = { key: string; ref: NodeRef; local: boolean }

/** Live, per-observer optimization. Never memoize a failed row, a check at
 * event time or a publication/step verification. Cross-row selectors and
 * external accessible names use the full solver instead. */
export class RowCache {
  private records = new WeakMap<Element, Hit>()
  private area?: DomRoot | Element
  private readonly rowSelector: string
  private constructor(selector: string) { this.rowSelector = selector }

  static forPlan(plan: Plan) {
    const { target, units } = plan.bundle
    if (!units || target.cardinality !== 'onePerUnit') return
    // A strict subset of CSS. Combinators with sibling/positional dependence,
    // pseudo classes and escaped selector syntax are evaluated from scratch.
    if (plan.selectors.some(css => /[:+~,|\\]/.test(css))) return
    if ([...target.must, ...target.exclude, ...target.signals, ...units.must ?? []]
      .some(f => !['role', 'name', 'text', 'tag', 'attribute', 'ancestor', 'self'].includes(f.kind))) return
    return new RowCache(units.css)
  }
  reset() {
    this.area = undefined
    this.records = new WeakMap()
  }
  enter(area: Element | DomRoot) {
    if (area !== this.area) this.reset()
    if (area.querySelector('[aria-labelledby],[aria-owns],label[for],input,select,textarea')) {
      this.reset()
      return false
    }
    this.area = area
    return true
  }
  invalidate(records: MutationRecord[]) {
    if (!this.area) return
    for (const change of records) {
      if (change.type === 'childList' && change.target === this.area) {
        const changed = [...change.addedNodes, ...change.removedNodes]
        if (changed.every(node => node.nodeType === 1 && (node as Element).matches(this.rowSelector))) {
          for (const row of changed) this.records.delete(row as Element)
          continue
        }
      }
      const el: Element | null = change.target.nodeType === 1 ? change.target as Element : change.target.parentElement
      const row: Element | null | undefined = el?.closest(this.rowSelector)
      // An ancestor change may affect every row, including a row that no
      // longer matches the old selector. Nested units are not cached here.
      if (!row || row.parentNode !== this.area) return this.reset()
      this.records.delete(row)
    }
  }
  get(row: Element, key: string) {
    const hit = this.records.get(row)
    return hit?.key === key ? hit : undefined
  }
  store(row: Element, hit: Hit) {
    if (row.parentNode === this.area) this.records.set(row, hit)
  }
}
