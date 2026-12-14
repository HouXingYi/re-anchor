import { observePlan } from './observe.js'
import { evaluate } from './resolve.js'
import type { DomRoot, LocalRootAdapter, NodeRef } from './types.js'

function id() {
  return crypto.getRandomValues(new Uint32Array(4)).join('-')
}

function createReferences(epoch: string) {
  const refs = new WeakMap<Element, NodeRef>()
  const handles = new Map<string, WeakRef<Element>>()
  const cleanup = new FinalizationRegistry<string>((token) => handles.delete(token))
  const ids = new WeakMap<Node, string>()
  let serial = 0
  function reference(node: Element) {
    const root = node.getRootNode()
    if (!ids.has(root)) ids.set(root, id())
    const rootId = ids.get(root)!
    const current = refs.get(node)
    if (current && current.rootId === rootId) return current
    const value = Object.freeze({ rootId, epoch, token: String(++serial) })
    refs.set(node, value)
    handles.set(value.token, new WeakRef(node))
    cleanup.register(node, value.token)
    return value
  }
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
      // composedPath 里可能包含其他文档创建的节点，不能用当前 realm 的 instanceof。
      const eventTarget = path.find((node) => (node as Node)?.nodeType === 1) as Element | undefined
      if (!eventTarget) return 'exclude'
      const { result } = evaluate({ ...context, plan, mode: 'live', eventTarget })
      if (result.targets.some((ref) => path.includes(resolve(ref)!))) return 'match'
      return ['uncertain', 'unavailable'].includes(result.decision) ? 'uncertain' : 'exclude'
    },
  }
}
