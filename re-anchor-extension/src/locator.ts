import { finder } from '@medv/finder'
import { accessibleName, roleOf, type DomRoot, type Feature, type FingerprintV1, type RootHop, type Signal } from '@re-anchor/matcher'

export const pathOrigin = () => ({ origin: location.origin, pathPrefix: location.pathname })
export const safeText = (value: string) => value.trim().replace(/\s+/g, ' ').slice(0, 120)
  .replace(/(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w.-]+|\d{6,}|(?:token|password|cookie|bearer|密码|验证码|口令)\s*[:=：]?\s*\S*/gi, '[脱敏]')
export const isSensitive = (el: Element) => !!el.closest('input[type=password],input[type=file],[autocomplete*=password],[autocomplete=one-time-code],[autocomplete^="cc-"]') ||
  /pass(word|wd)?|token|secret|captcha|credential|otp|密码|验证码|支付|信用卡/i.test(
    ['id', 'name', 'autocomplete', 'placeholder', 'aria-label'].map(k => el.getAttribute(k)).join(' '))
export const interactive = 'button,a[href],input,textarea,select,summary,[role=button],[role=option],[role=tab],[role=menuitem],[contenteditable=true]'
export const clickable = (original: Element) => original.closest(interactive) || original
export const actionKeys = ['data-op', 'data-action', 'data-command', 'data-act', 'data-testid', 'data-test', 'name']
const volatile = /^(active|selected|disabled|loading|is-|css-|ant-|ng-)|[0-9]{4,}/i
export const simpleClass = (el: Element) => Array.from(el.classList).find(s => /^[a-z_][a-z0-9_-]{1,64}$/i.test(s) && !volatile.test(s))
const stableId = (str: string) => /^[a-z_][a-z0-9_-]{1,64}$/i.test(str) && !volatile.test(str) && !/\d$/.test(str)
const dataKey = (key: string) => /^data-[a-z][a-z0-9_-]{0,50}$/.test(key) &&
  !actionKeys.includes(key) && !/secret|password|token|phone|mail|customer|address|user|auth|session|nonce|track|react|vue|style|state|index|position|ordinal|offset|status|count|rank/.test(key)
export const safeAttr = (value: string) => /^[\p{Letter}\d_-]{1,80}$/u.test(value)
export const attr = (name: string, value: string) => '[' + CSS.escape(name) + '="' + CSS.escape(value) + '"]'
function unique(el: Element, css: string) {
  const hits = (el.getRootNode() as DomRoot).querySelectorAll(css)
  return hits.length === 1 && hits[0] === el
}

/** Scope anchors may not depend on incidental sibling order. */
export function anchor(el: Element): string {
  const tag = CSS.escape(el.localName)
  const choices = [tag]
  const cls = simpleClass(el)
  if (cls) choices.unshift(tag + '.' + CSS.escape(cls))
  if (stableId(el.id)) choices.unshift('#' + CSS.escape(el.id))
  for (const { name, value } of Array.from(el.attributes)) {
    if ((dataKey(name) || actionKeys.includes(name)) && safeAttr(value)) choices.unshift(attr(name, value))
  }
  for (const selector of choices) if (unique(el, selector)) return selector
  if (el.getRootNode() === document && document.body?.contains(el)) {
    try {
      const generated = finder(el, {
        root: document.body, idName: stableId, className: s => !volatile.test(s),
        attr: (k, v) => actionKeys.includes(k) && safeAttr(v),
        maxNumberOfPathChecks: 100, timeoutMs: 30
      })
      if (!/:nth-|:first-|:last-/.test(generated) && unique(el, generated)) return generated
    } catch { /* no stable, bounded selector */ }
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
function rowContext(el: Element) {
  for (let row = el.parentElement; row?.parentElement; row = row.parentElement) {
    const container: Element = row.parentElement
    for (const { name, value } of Array.from(row.attributes)) {
      if (!dataKey(name) || !safeAttr(value)) continue
      const css = '[' + name + ']'
      const peers = [...container.children].filter(child => child.hasAttribute(name))
      if (peers.length < 2 && !row.matches('article,tr,li,[role="row"],[role="listitem"],.row')) continue
      if (new Set(peers.map(peer => peer.getAttribute(name))).size !== peers.length) continue
      let regionCss: string | undefined
      try { regionCss = anchor(container) } catch {
        const all = (el.getRootNode() as DomRoot).querySelectorAll(css)
        if (all.length !== peers.length) continue
      }
      // Identify rows independently of the key when the whole section uses
      // a semantic row tag. A later missing key must not shrink the row set.
      const tag = row.localName
      const byTag = regionCss && row.matches('article,tr,li') &&
        container.querySelectorAll(tag).length === peers.length && peers.every(peer => peer.localName === tag)
      return { row, regionCss, key: name, value, css: byTag ? tag : css }
    }
  }
}

export function generate(el: Element) {
  if (isSensitive(el)) throw Error('SENSITIVE_CONTROL')
  const label = safeText(accessibleName(el))
  const role = roleOf(el)
  const roots = shadowPath(el)
  const cls = simpleClass(el)
  const action = actionKeys.find(key => safeAttr(el.getAttribute(key) || ''))
  const context = rowContext(el)
  const signals: Signal[] = []
  const must: Feature[] = [{ kind: 'role', equals: role }]
  if (label && !label.includes('[脱敏]')) signals.push({ kind: 'name', equals: label, weight: 4 })
  if (action) signals.push({ kind: 'attribute', name: action, equals: el.getAttribute(action)!, weight: 3 })
  const rowClass = context && simpleClass(context.row)
  if (rowClass) signals.push({ kind: 'ancestor', css: '.' + CSS.escape(rowClass), weight: 3 })
  if (signals.length < 2) signals.push({ kind: 'tag', equals: el.localName, weight: 2 })
  if (signals.length < 2 && stableId(el.id)) signals.push({ kind: 'attribute', name: 'id', equals: el.id, weight: 2 })
  const resolvedSignals = signals.length >= 2 ? signals : []
  let css: string
  if (context) {
    css = cls ? el.localName + '.' + CSS.escape(cls) : action ? attr(action, el.getAttribute(action)!) : el.localName
  } else {
    try { css = anchor(el) } catch { css = el.localName }
  }
  const region = context?.regionCss ? { css: context.regionCss, cardinality: 'one' as const } : undefined
  const single: FingerprintV1 = {
    schemaVersion: 1, enginePolicy: 'dom-v1',
    intent: '定位' + (context ? '指定行的' : '') + '「' + (label || role) + '」',
    scope: { ...pathOrigin(), roots },
    ...(region && { region }),
    ...(context && {
      units: { css: context.css, unitKey: context.key },
      identity: { kind: 'unitKeyEquals', key: context.key, expected: context.value }
    }),
    target: {
      cardinality: 'one', css: [context ? [region?.css, attr(context.key, context.value), css].filter(Boolean).join(' ') : css],
      must, signals: resolvedSignals, exclude: []
    },
    verify: { ready: region ? 'regionVisible' : 'documentReady', coverage: context ? 'specifiedUnit' : 'target', empty: 'reject' }
  }
  const candidates = [{ name: '指定元素', fingerprint: single, explanation: context ? '按行标识锁定单项，换序后仍核对原对象。' : '依靠当前页面、角色和局部特征识别。' }]
  if (context) {
    const group = structuredClone(single)
    delete group.identity
    group.intent = '当前区域每行的「' + (label || role) + '」，包含新增行，排除其他区域'
    group.target.cardinality = 'onePerUnit'
    group.target.css = [[region?.css, context.css, css].filter(Boolean).join(' ')]
    group.verify = { ...group.verify, coverage: 'eachUnit', empty: 'requireEvidence', emptyCss: '.empty,[data-empty="true"]' }
    candidates.push({ name: '每行一个', fingerprint: group, explanation: '按当前行集合逐项核对，自动包含新增行。' })
  }
  return { intent: single.intent, fingerprint: single, candidates,
    summary: '控件角色 ' + role + (context ? '，存在按业务属性区分的行结构' : '，尚未识别重复行') }
}
