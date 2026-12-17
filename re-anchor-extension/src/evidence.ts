import {
  accessibleName,
  compile,
  layoutBounds,
  locatePopup,
  popupBounds,
  sdkVersion,
  type DomRoot,
  type FingerprintV1,
  type LocalRootAdapter,
  type MatchResult,
} from '@re-anchor/matcher'
import type { Snapshot } from '../../contracts/policy'
import { localRoot } from './anchors'
import { iconPath, isSensitive, safeText } from './controls'
import { mediaLabel, publicDestination } from './links'
import { isAreaRule } from './regions'

const unsafeTag =
  /^(script|link|base|style|iframe|frame|object|embed|template|meta|noscript|source|svg|math|textarea|portal|applet|xmp|plaintext|noembed|noframes|title)$/i
const attribute =
  /^(id|class|role|name|type|title|alt|for|disabled|hidden|dir|open|checked|selected|placeholder|popovertarget|aria-[a-z-]+|data-[a-z][\w-]*)$/i
const forbidden =
  /secret|token|nonce|credentials?|auth|password|signature|cookie|access[-_]?key|^data-ra-|^data-v-|^data-react/i
const encoder = new TextEncoder()

// 仅在显式采集时执行，不向业务页面注入标识，不复制可执行属性、URL 参数、脚本及表单值。
function freeze(
  root: DomRoot,
  expectedNodes: Element[],
  layoutParent?: Element | null,
  popupPanel?: Element,
) {
  const doc = document.implementation.createHTMLDocument('')
  const selected = new Set(expectedNodes)
  const matched: string[] = []
  const bytes = 3_000_000
  let count = 0,
    remaining = bytes,
    truncated = false
  const freezeNode = (source: Element, depth: number): Element | undefined => {
    // 仅创建全新的静态几何图标。SVG 原始节点及其属性、动画、脚本和引用都不进入快照。
    if (source.localName === 'svg' && remaining >= 4096 && count < 23990) {
      const icon = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
      const bounds = source.getBoundingClientRect()
      icon.setAttribute('width', String(Math.round(bounds.width)))
      icon.setAttribute('height', String(Math.round(bounds.height)))
      for (const path of source.querySelectorAll('path[d]')) {
        if (icon.childElementCount >= 6) break
        const d = iconPath(path)
        if (!d) continue
        const shape = doc.createElementNS(icon.namespaceURI, 'path')
        shape.setAttribute('d', d)
        icon.append(shape)
      }
      if (!icon.childElementCount) return
      remaining -= encoder.encode(icon.outerHTML).length
      count += icon.childElementCount + 1
      return icon
    }
    if (
      unsafeTag.test(source.localName) ||
      isSensitive(source) ||
      source.matches('[contenteditable]')
    )
      return
    if (depth > 96 || count >= 24000 || remaining < 256) {
      truncated = true
      return
    }
    const tag = /^[a-z][\w-]*$/i.test(source.localName) ? source.localName : 'div'
    const copy = doc.createElement(tag)
    const id = String(++count)
    copy.setAttribute('data-ra-id', id)
    if (selected.has(source)) matched.push(id)
    for (const { name, value } of source.attributes) {
      if (
        !attribute.test(name) ||
        forbidden.test(name) ||
        value.length > 512 ||
        /https?:|javascript:|data:|[<>]/i.test(value)
      )
        continue
      if (
        name === 'class' ||
        name === 'id' ||
        name === 'role' ||
        name.startsWith('data-') ||
        name.startsWith('aria-')
      )
        copy.setAttribute(name, value)
      else copy.setAttribute(name, safeText(value))
    }
    if (tag === 'a' && source.hasAttribute('href')) {
      const path = publicDestination(source)
        ? source.getAttribute('href')!.trim().split(/[?#]/)[0]
        : '#'
      copy.setAttribute('href', path)
    }
    const style = getComputedStyle(source)
    if (style.display === 'none') copy.hidden = true
    else if (style.visibility === 'hidden' || style.opacity === '0')
      copy.style.visibility = 'hidden'
    else if (['flex', 'inline-flex', 'grid', 'contents'].includes(style.display)) {
      copy.style.display = style.display
      if (style.display === 'grid')
        copy.style.gridTemplateColumns = style.gridTemplateColumns.slice(0, 300)
      if (style.display.includes('flex')) copy.style.flexFlow = style.flexFlow
    }
    if (['img', 'video', 'canvas'].includes(tag) || !source.childNodes.length) {
      copy.style.width = style.width
      copy.style.height = style.height
    }
    if (source === popupPanel) {
      const rect = popupBounds(source) ?? source.getBoundingClientRect()
      copy.style.boxSizing = 'border-box'
      copy.style.width = rect.width + 'px'
      copy.style.height = rect.height + 'px'
      copy.style.overflow = 'hidden'
    }
    // 网格跨行以及响应式样式不会随页面快照保留。只冻结该组的直接同级布局，
    // 让实验室在不同宽度下仍能核对同一批卡位。
    if (layoutParent && (layoutParent === source || source.parentElement === layoutParent)) {
      const rect = source.getBoundingClientRect()
      const area = layoutParent.getBoundingClientRect()
      copy.style.boxSizing = 'border-box'
      copy.style.width = rect.width + 'px'
      copy.style.height = rect.height + 'px'
      copy.style.margin = '0'
      if (source === layoutParent) {
        copy.style.position = 'relative'
        copy.style.display = 'block'
      } else {
        copy.style.position = 'absolute'
        copy.style.left = rect.left - area.left + 'px'
        copy.style.top = rect.top - area.top + 'px'
        copy.style.overflow = 'hidden'
      }
    }
    remaining -= encoder.encode(copy.outerHTML).length
    for (const child of source.childNodes) {
      if (remaining < 256 || count >= 24000) {
        truncated = true
        break
      }
      if (child.nodeType === 3) {
        const raw = child.textContent ?? ''
        if (raw.length > 2048) truncated = true
        const text = raw.replace(/[\w.+-]+@[\w.-]+|\d{8,}/g, '[脱敏]').slice(0, 2048)
        remaining -= encoder.encode(text).length
        copy.append(text)
      }
      if (child instanceof Element) {
        const item = freezeNode(child, depth + 1)
        if (item) copy.append(item)
      }
    }
    return copy
  }
  if (root === document) {
    if (document.body) {
      const body = freezeNode(document.body, 0)
      if (body) doc.body.replaceWith(body)
    }
  } else {
    for (const child of root.children) {
      const captured = freezeNode(child, 0)
      if (captured) doc.body.append(captured)
    }
  }
  if (matched.length !== expectedNodes.length) truncated = true
  return {
    html: doc.body.outerHTML,
    expected: matched,
    count,
    truncated,
    localRoot: window !== parent || root !== document,
  }
}

export function snapshot(
  adapter: LocalRootAdapter,
  fp?: FingerprintV1,
  clicked?: Element,
): Snapshot {
  const plan = fp && compile(fp)
  const root = localRoot(plan?.bundle.scope)
  const result = plan && adapter.query(plan, 'verify')
  const targets =
    result?.decision === 'matched'
      ? result.targets.map((ref) => adapter.resolve(ref)).filter((el): el is Element => !!el)
      : []
  const selected = targets.find((el) => el === clicked) ?? targets[0] ?? clicked
  const layout = fp?.target.layoutGroup
  const popup = fp?.target.popup
  const popupPanel = popup && fp.region ? locatePopup(root, popup, fp.region.css).panel : undefined
  const box = layout ? layoutBounds(targets) : selected?.getBoundingClientRect()
  const rect = box && { x: box.left, y: box.top, width: box.width, height: box.height }
  return {
    ...freeze(root, targets, layout && targets[0]?.parentElement, popupPanel),
    url: location.href,
    rect,
    sdkVersion,
  }
}

function readableLabel(el: Element) {
  if (isSensitive(el)) return '[脱敏]'
  if (el.matches('a[href],[role=link]'))
    return safeText(mediaLabel(el) ?? accessibleName(el)) || el.localName
  return safeText(accessibleName(el)) || el.localName
}

export function describe(
  result: MatchResult,
  adapter: LocalRootAdapter,
  fingerprint: FingerprintV1,
) {
  const labels: string[] = [],
    items: string[] = [],
    nodes: Element[] = [],
    actual: string[] = []
  const units = fingerprint.units
  for (const ref of result.targets) {
    const el = adapter.resolve(ref)
    if (!el) continue
    const label = isAreaRule(fingerprint)
      ? (result.targets.length === 1 && fingerprint.region?.heading?.equals) || '整块区域'
      : readableLabel(el)
    const key = units?.unitKey && el.closest(units.css)?.getAttribute(units.unitKey)
    labels.push(label)
    items.push(key || label)
    nodes.push(el)
    if (el.hasAttribute('data-ra-id')) actual.push(el.getAttribute('data-ra-id')!)
  }
  const diagnostics = result.verification?.candidates?.map(({ ref, ...scores }) => {
    const node = adapter.resolve(ref)
    return {
      ...scores,
      key: node?.getAttribute('data-ra-id') ?? ref.token,
      label: node ? (isAreaRule(fingerprint) ? '整块区域' : readableLabel(node)) : '',
    }
  })
  const report = {
    ...result,
    labels,
    items,
    actual,
    diagnostics,
    count: result.targets.length,
    rawCount: result.verification?.rawCount ?? 0,
  }
  return { report, nodes }
}
