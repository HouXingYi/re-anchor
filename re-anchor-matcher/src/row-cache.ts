import type { Boundary } from './scope.js'
import type { NodeRef, Plan } from './types.js'

type Hit = { key: string; ref: NodeRef; local: boolean }
const localFeatures = new Set(['role', 'name', 'text', 'tag', 'attribute', 'ancestor', 'self'])
const externalLabels = '[aria-labelledby],[aria-owns],label[for],input,select,textarea'

function dependsOnOtherRows(plan: Plan) {
  // 兄弟关系、位置、伪类和转义表达式可能跨行。遇到这些规则时全部重查。
  if (plan.selectors.some((css) => /[:+~,|\\]/.test(css))) return true
  const { units, target } = plan.bundle
  const features = [...target.must, ...target.exclude, ...target.signals, ...(units?.must ?? [])]
  return features.some((feature) => !localFeatures.has(feature.kind))
}

/** 每个观察订阅单独保存已证明的行。事件路径、发布验证与回放绝不读取缓存。 */
export class RowCache {
  private records = new WeakMap<Boundary, Hit>()
  private area?: Boundary
  private constructor(private readonly rowSelector: string) {}

  static forPlan(plan: Plan) {
    const { units, target } = plan.bundle
    if (!units || target.cardinality !== 'onePerUnit' || dependsOnOtherRows(plan)) return
    return new RowCache(units.css)
  }

  reset() {
    this.area = undefined
    this.records = new WeakMap()
  }

  enter(area: Boundary) {
    if (area !== this.area) this.reset()
    if (area.querySelector(externalLabels)) {
      this.reset()
      return false
    }
    this.area = area
    return true
  }

  private affectedRows(change: MutationRecord): Element[] | undefined {
    if (change.type === 'childList' && change.target === this.area) {
      const nodes = [...change.addedNodes, ...change.removedNodes]
      if (
        nodes.every((node) => node.nodeType === 1 && (node as Element).matches(this.rowSelector))
      ) {
        return nodes as Element[]
      }
    }
    const target = change.target
    const el = target.nodeType === 1 ? (target as Element) : target.parentElement
    const row = el?.closest(this.rowSelector)
    if (row && row.parentNode === this.area) return [row]
  }

  invalidate(records: MutationRecord[]) {
    if (!this.area) return
    for (const change of records) {
      const rows = this.affectedRows(change)
      // 变动可能发生在列表外、原选择器失效的行或嵌套行中，此时无法局部失效。
      if (!rows) return this.reset()
      for (const row of rows) this.records.delete(row)
    }
  }

  get(row: Boundary, key: string) {
    const hit = this.records.get(row)
    return hit?.key === key ? hit : undefined
  }

  store(row: Boundary, hit: Hit) {
    if (row.parentNode === this.area) this.records.set(row, hit)
  }
}
