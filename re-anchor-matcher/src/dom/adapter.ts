/**
 * @fileoverview 浏览器本地 DOM 适配器工厂（Local DOM RootAdapter）。
 *
 * 本文件职责：
 * - 创建绑定到单个 `Document` 或 `ShadowRoot` 的 `LocalRootAdapter` 实例（`createDOMAdapter`）。
 * - 维护基于 `WeakMap`、`WeakRef` 与 `FinalizationRegistry` 的节点引用双向注册表，签发带
 *   `rootId`、`epoch` 与单调 `token` 的冻结 `NodeRef`，既防止内存泄漏，又防止跨文档/跨代次/
 *   已脱离页面的陈旧引用被错误反解。
 * - 提供同步 `query`、`observe` 以及事件捕获阶段同步复核 `checkTarget`（不读取行缓存）。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `src/index.ts` 对外导出 `createDOMAdapter`，供业务接入方与测试直接创建适配器。
 * - 下游：调用 `src/core/resolve.ts`（`evaluate`）执行单次查询与事件路径核验，调用
 *   `src/core/observe.ts`（`observePlan`）启动响应式持续观察。
 */

import { observePlan } from '../core/observe.js'
import { evaluate } from '../core/resolve.js'
import type { DomRoot, LocalRootAdapter, NodeRef } from '../types.js'

/**
 * 生成 128 位加密安全随机标识，用作文档代次（`epoch`）与每个 `DomRoot` 的唯一 `rootId`。
 */
function id() {
  return crypto.getRandomValues(new Uint32Array(4)).join('-')
}

/**
 * 构建绑定到指定文档代次（`epoch`）的节点引用签发器与反解器。
 *
 * 内存与安全机制：
 * - `refs`（`WeakMap<Element, NodeRef>`）确保同一元素在同一根下反复命中时复用同一个 `NodeRef`
 *   对象引用，方便观察器用 `Set` 直接对比 `added`/`removed`；
 * - `handles`（`Map<string, WeakRef<Element>>`）配合 `FinalizationRegistry` 在元素被 GC 后自动
 *   清除条目，避免长时间驻留页面产生泄漏；
 * - `resolve` 时同时校验在树状态、代次、所属根以及令牌一致性，杜绝节点搬家或伪造引用误命中。
 */
function createReferences(epoch: string) {
  const refs = new WeakMap<Element, NodeRef>()
  const handles = new Map<string, WeakRef<Element>>()
  const cleanup = new FinalizationRegistry<string>((token) => handles.delete(token))
  const ids = new WeakMap<Node, string>()
  let serial = 0

  /** 为元素签发或复用冻结的 `NodeRef` */
  function reference(node: Element) {
    const root = node.getRootNode()
    if (!ids.has(root)) ids.set(root, id())
    const rootId = ids.get(root)!
    const current = refs.get(node)
    // 只有元素仍处于原文档根内时才复用旧引用；跨根移动后重新签发新令牌
    if (current && current.rootId === rootId) return current
    const value = Object.freeze({ rootId, epoch, token: String(++serial) })
    refs.set(node, value)
    handles.set(value.token, new WeakRef(node))
    cleanup.register(node, value.token)
    return value
  }

  /** 将 `NodeRef` 安全反解为真实在树 DOM 元素；任一一致性条件不满足即返回 `null` */
  function resolve(reference: NodeRef) {
    const el = handles.get(reference.token)?.deref()
    return el?.isConnected &&
      epoch === reference.epoch &&
      ids.get(el.getRootNode()) === reference.rootId &&
      refs.get(el)?.token === reference.token
      ? el
      : null
  }

  return { reference, resolve }
}

/**
 * 创建面向当前浏览器文档或 ShadowRoot 的本地同步适配器。
 *
 * @param base 查询与观察的起始 DOM 根（`Document` 或开放 `ShadowRoot`）
 * @param options 可选配置；`epoch` 允许宿主显式指定文档代次标识，缺省自动生成随机标识
 * @returns 实现 `LocalRootAdapter` 契约的本地适配器实例
 */
export function createDOMAdapter(
  base: DomRoot,
  options: { epoch?: string } = {},
): LocalRootAdapter {
  const epoch = options.epoch || id()
  const { reference, resolve } = createReferences(epoch)
  const context = { base, epoch, reference, revision: 0 }

  return {
    resolve,
    query(plan, mode) {
      return evaluate({ ...context, plan, mode }).result
    },
    observe(plan, callback) {
      return observePlan(plan, context, callback)
    },
    checkTarget(plan, path) {
      // `event.composedPath()` 中可能包含来自其他 iframe / 文档 realm 的节点，
      // 不能使用当前 realm 的 `instanceof Element`，改用跨 realm 安全的 `nodeType === 1` 判断。
      const eventTarget = path.find((node) => (node as Node)?.nodeType === 1) as Element | undefined
      if (!eventTarget) return 'exclude'
      // 同步事件复核绝不传 `cache`，始终基于当前真实 DOM 状态以 `live` 模式就地核验
      const { result } = evaluate({ ...context, plan, mode: 'live', eventTarget })
      if (result.targets.some((ref) => path.includes(resolve(ref)!))) return 'match'
      // 仅当评估结果本身处于不确定/不可用态（如预算耗尽、歧义、浮层不安全）时才保守返回 `uncertain`
      return ['uncertain', 'unavailable'].includes(result.decision) ? 'uncertain' : 'exclude'
    },
  }
}
