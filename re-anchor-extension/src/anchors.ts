import { finder } from '@medv/finder'
import type { DomRoot, RootHop } from '@re-anchor/matcher'
import type { Scope } from './wire'

export const actionKeys = [
  'data-op',
  'data-action',
  'data-command',
  'data-act',
  'data-testid',
  'data-test',
  'name',
]
const volatile = /^(active|selected|disabled|loading|is-|css-|ant-|ng-)|[0-9]{4,}/i
export const simpleClass = (el: Element) =>
  Array.from(el.classList).find((s) => /^[a-z_][a-z0-9_-]{1,64}$/i.test(s) && !volatile.test(s))
export const stableId = (str: string) =>
  /^[a-z_][a-z0-9_-]{1,64}$/i.test(str) && !volatile.test(str) && !/\d$/.test(str)
export const dataKey = (key: string) =>
  /^data-[a-z][a-z0-9_-]{0,50}$/.test(key) &&
  !actionKeys.includes(key) &&
  !/secret|password|token|signature|sign|access[-_]?key|credential|cookie|spm|^data-v-|phone|mail|customer|address|user|auth|session|nonce|track|react|vue|style|state|index|position|ordinal|offset|status|count|rank|stock|price|quantity/.test(
    key,
  )
export const safeAttr = (value: string) => /^[\p{Letter}\d_-]{1,80}$/u.test(value)
export const attr = (name: string, value: string) =>
  '[' + CSS.escape(name) + '="' + CSS.escape(value) + '"]'
function unique(el: Element, css: string) {
  const hits = (el.getRootNode() as DomRoot).querySelectorAll(css)
  return hits.length === 1 && hits[0] === el
}

/** 定位文档或组件根时不能依赖碰巧相同的兄弟顺序。 */
export function anchor(el: Element): string {
  const tag = CSS.escape(el.localName)
  const choices = [tag]
  if (el.matches('iframe')) {
    const path = (el.getAttribute('src') ?? '').split(/[?#]/, 1)[0]
    if (
      path &&
      path.length <= 180 &&
      /^(?:(?:https?:)?\/\/[a-z0-9.-]+(?::\d+)?)?[a-z0-9_~./-]+$/i.test(path)
    ) {
      const escaped = CSS.escape(path)
      choices.unshift(
        'iframe:is([src="' + escaped + '"],[src^="' + escaped + '?"],[src^="' + escaped + '#"])',
      )
    }
    const title = el.getAttribute('title')
    if (title && safeAttr(title)) choices.unshift('iframe' + attr('title', title))
  }
  const cls = simpleClass(el)
  if (cls) choices.unshift(tag + '.' + CSS.escape(cls))
  if (stableId(el.id)) choices.unshift('#' + CSS.escape(el.id))
  for (const { name, value } of Array.from(el.attributes)) {
    if ((dataKey(name) || actionKeys.includes(name)) && safeAttr(value))
      choices.unshift(attr(name, value))
  }
  for (const selector of choices) if (unique(el, selector)) return selector
  if (el.getRootNode() === document && document.body?.contains(el)) {
    try {
      const generated = finder(el, {
        root: document.body,
        idName: stableId,
        className: (s) => !volatile.test(s),
        attr: (k, v) => actionKeys.includes(k) && safeAttr(v),
        maxNumberOfPathChecks: 100,
        timeoutMs: 30,
      })
      if (!/:nth-|:first-|:last-/.test(generated) && unique(el, generated)) return generated
    } catch {
      /* no stable, bounded selector */
    }
  }
  throw Error('AMBIGUOUS_ROOT')
}

export function shadowPath(el: Element) {
  const roots: RootHop[] = []
  let root = el.getRootNode()
  while (root instanceof ShadowRoot) {
    roots.unshift({ kind: 'openShadow', host: { css: anchor(root.host) } })
    root = root.host.getRootNode()
  }
  return roots
}

/** 工作线程已进入目标 frame，此处只解析该文档内的开放组件。 */
export function localRoot(scope?: Scope, onRoot?: (root: DomRoot) => void) {
  let root: DomRoot = document
  if (
    scope &&
    (location.origin !== scope.origin || !location.pathname.startsWith(scope.pathPrefix))
  )
    throw Error('OUTSIDE_SCOPE')
  for (const hop of scope?.roots ?? []) {
    const hosts: NodeListOf<Element> = root.querySelectorAll(hop.host.css)
    if (hop.kind !== 'openShadow' || hosts.length !== 1 || !hosts[0].shadowRoot)
      throw Error('ROOT_UNAVAILABLE')
    root = hosts[0].shadowRoot
    onRoot?.(root)
  }
  return root
}
