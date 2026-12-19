/**
 * @fileoverview 观察器专用的逐行匹配结果增量缓存（Row-Level Incremental Cache）。
 *
 * 本文件职责：
 * - 为结构简单、行间完全独立的 `onePerUnit` 观察计划缓存每行已证明的命中结果（`RowCache`）。
 * - 当大列表仅有少数行发生增删或行内变更时，仅精准失效受影响的行条目，未变动行在下次观察扫描时
 *   直接复用 `NodeRef`，显著降低千行级列表的持续观察 CPU 开销。
 * - 当检测到跨行 CSS 选择器、非局部特征、外部标签（`aria-labelledby` / `label[for]` 等）或
 *   无法安全归属单行的变动时，自动退化为整区重置，确保零误命中。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `src/core/observe.ts` 按计划创建并在收到 `MutationRecord` 或全局事件时触发 `invalidate`/`reset`；
 *   由 `src/core/resolve.ts` 在观察扫描期间执行 `enter`/`get`/`store`。
 * - 下游：仅依赖 `src/dom/scope.ts` 与 `src/types.ts` 的类型声明。
 *
 * 安全红线：单次查询（`query`）与点击捕获阶段同步复核（`checkTarget`）绝不使用行缓存。
 */

import type { Boundary } from './scope.js'
import type { NodeRef, Plan } from '../types.js'

/** 单行缓存记录：保存业务键校验值、已证明目标的 `NodeRef` 以及是否来自 L1 局部恢复 */
type Hit = { key: string; ref: NodeRef; local: boolean }

/**
 * 仅依赖候选元素自身及其所在行内部结构的特征类型白名单。
 * 诸如 `visible`（受视口/祖先样式影响）、`adjacent`（受相邻行影响）、`descendant`/`layoutDescendant`
 * 或嵌套逻辑组合等不在白名单内，遇到时禁用行缓存以防跨行/外部副作用漏检。
 */
const localFeatures = new Set(['role', 'name', 'text', 'tag', 'attribute', 'ancestor', 'self'])

/**
 * 可能引入行外无障碍标签引用或表单关联的 DOM 选择器集合。
 * 一旦区域内存在此类元素，外部节点变动可能悄然改变行内控件的 `accessibleName`，须整体停用缓存。
 */
const externalLabels = '[aria-labelledby],[aria-owns],label[for],input,select,textarea'

/**
 * 判断执行计划是否可能存在跨行依赖。
 *
 * 凡选择器包含伪类/伪元素（`:`）、兄弟组合符（`+`、`~`）、选择器列表（`,`）、命名空间（`|`）
 * 或转义字符（`\`），或使用了 `localFeatures` 之外的特征规则，均判定为可能跨行，不启用行缓存。
 */
function dependsOnOtherRows(plan: Plan) {
  if (plan.bundle.schemaVersion !== 1) return true
  if (plan.selectors.some((css) => /[:+~,|\\]/.test(css))) return true
  const { units, target } = plan.bundle
  const features = [...target.must, ...target.exclude, ...target.signals, ...(units?.must ?? [])]
  return features.some((feature) => !localFeatures.has(feature.kind))
}

/**
 * 观察器专属的逐行增量缓存容器。
 * 每个观察订阅持有独立实例；事件同步复核和单次核验查询绝不读取此缓存。
 */
export class RowCache {
  /** 使用 `WeakMap` 按行 DOM 元素索引缓存，行节点被移除并回收后自动释放 */
  private records = new WeakMap<Boundary, Hit>()
  /** 当前缓存所绑定的业务区域节点；区域实例切换时自动整区清空 */
  private area?: Boundary

  private constructor(private readonly rowSelector: string) {}

  /**
   * 检查执行计划是否具备启用行缓存的资格；满足条件时返回新实例，否则返回 `undefined`。
   *
   * 启用前提：必须声明 `units`、目标基数为 `onePerUnit` 且不存在任何跨行规则依赖。
   */
  static forPlan(plan: Plan) {
    if (plan.bundle.schemaVersion !== 1) return
    const { units, target } = plan.bundle
    if (!units || target.cardinality !== 'onePerUnit' || dependsOnOtherRows(plan)) return
    return new RowCache(units.css)
  }

  /** 清空当前区域绑定与全部行缓存记录 */
  reset() {
    this.area = undefined
    this.records = new WeakMap()
  }

  /**
   * 在本轮评估进入业务区域前校验缓存可用性。
   * 若区域切换（如同构标题变更导致区域易主）则先重置；若区域内存在外部标签/表单关联元素则禁用缓存返回 `false`。
   *
   * @param area 当前帧解析出的业务区域边界
   * @returns 本轮评估是否允许读取/写入该行缓存
   */
  enter(area: Boundary) {
    if (area !== this.area) this.reset()
    if (area.querySelector(externalLabels)) {
      this.reset()
      return false
    }
    this.area = area
    return true
  }

  /**
   * 尝试将单条 `MutationRecord` 精确映射到受影响的直接子行列表。
   *
   * 仅支持两类可安全局部化的变更：
   * 1. `area` 直接子节点的 `childList` 增删，且所有增删节点本身都匹配 `rowSelector`；
   * 2. 发生在某一行内部的变更，且该行恰好是 `this.area` 的直接子元素。
   * 其余情况（如修改 `area` 自身 class 触发排除规则、嵌套行变更、或行元素自身选择器已失效）返回 `undefined` 触发整区重置。
   */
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

  /**
   * 根据一批 DOM 变动记录执行精确行失效；只要任一条记录无法安全局部化，立即整区重置。
   *
   * @param records 本次 `MutationObserver` 回调收到的变动记录数组
   */
  invalidate(records: MutationRecord[]) {
    if (!this.area) return
    for (const change of records) {
      const rows = this.affectedRows(change)
      // 变动可能发生在列表外（如区域属性变更触发 ancestor exclude）、原选择器失效的行或嵌套行中，此时无法局部失效。
      if (!rows) return this.reset()
      for (const row of rows) this.records.delete(row)
    }
  }

  /**
   * 读取指定行的缓存命中；同时二次校验当前业务键 `key` 一致，防止行属性复用导致串键。
   */
  get(row: Boundary, key: string) {
    const hit = this.records.get(row)
    return hit?.key === key ? hit : undefined
  }

  /**
   * 仅对作为当前 `area` 直接子元素的行写入缓存，避免嵌套或非直属行逃逸 `invalidate` 追踪。
   */
  store(row: Boundary, hit: Hit) {
    if (row.parentNode === this.area) this.records.set(row, hit)
  }
}
