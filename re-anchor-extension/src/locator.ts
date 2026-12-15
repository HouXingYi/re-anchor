import {
  accessibleName,
  roleOf,
  type DomRoot,
  type FingerprintV1,
  type Signal,
} from '@re-anchor/matcher'
import {
  actionKeys,
  anchor,
  attr,
  dataKey,
  safeAttr,
  shadowPath,
  simpleClass,
  stableId,
} from './anchors'
import { isSensitive, safeText } from './controls'
import { linkCandidates, mediaLabel } from './links'

import type { Candidate } from './strategies'

const pathOrigin = () => ({ origin: location.origin, pathPrefix: location.pathname })

function rowContext(el: Element) {
  for (let row = el.parentElement; row?.parentElement; row = row.parentElement) {
    const container: Element = row.parentElement
    for (const { name, value } of Array.from(row.attributes)) {
      if (!dataKey(name) || !safeAttr(value)) continue
      const css = '[' + name + ']'
      const peers = [...container.children].filter((child) => child.hasAttribute(name))
      if (peers.length < 2 && !row.matches('article,tr,li,[role="row"],[role="listitem"],.row'))
        continue
      if (new Set(peers.map((peer) => peer.getAttribute(name))).size !== peers.length) continue
      let regionCss: string | undefined
      try {
        regionCss = anchor(container)
      } catch {
        const all = (el.getRootNode() as DomRoot).querySelectorAll(css)
        if (all.length !== peers.length) continue
      }
      // 尽量通过语义标签识别行，避免某行缺少身份属性时漏掉该行。
      const tag = row.localName
      const byTag =
        regionCss &&
        row.matches('article,tr,li') &&
        container.querySelectorAll(tag).length === peers.length &&
        peers.every((peer) => peer.localName === tag)
      return { row, regionCss, key: name, value, css: byTag ? tag : css }
    }
  }
}

function extractSignals(el: Element, label: string, action?: string, row?: Element) {
  const signals: Signal[] = []
  if (label && !label.includes('[脱敏]')) signals.push({ kind: 'name', equals: label, weight: 4 })
  if (action)
    signals.push({ kind: 'attribute', name: action, equals: el.getAttribute(action)!, weight: 3 })
  const rowClass = row && simpleClass(row)
  if (rowClass) signals.push({ kind: 'ancestor', css: '.' + CSS.escape(rowClass), weight: 3 })
  if (signals.length < 2) signals.push({ kind: 'tag', equals: el.localName, weight: 2 })
  if (signals.length < 2 && stableId(el.id))
    signals.push({ kind: 'attribute', name: 'id', equals: el.id, weight: 2 })

  return signals.length >= 2 ? signals : []
}

function controlSelector(el: Element, inRow: boolean, action?: string) {
  if (!inRow) {
    try {
      return anchor(el)
    } catch {
      return el.localName
    }
  }
  const cls = simpleClass(el)
  if (cls) return el.localName + '.' + CSS.escape(cls)
  if (action) return attr(action, el.getAttribute(action)!)
  return el.localName
}

function groupCandidate(
  single: FingerprintV1,
  title: string,
  rowSelector: string,
  control: string,
): Candidate {
  // 逐行语义必须去掉采集时的具体行键，否则新增行永远无法入选。
  const group = structuredClone(single)
  delete group.identity
  group.intent = '当前区域每行的「' + title + '」，包含新增行，排除其他区域'
  group.target.cardinality = 'onePerUnit'
  group.target.css = [[single.region?.css, rowSelector, control].filter(Boolean).join(' ')]
  group.verify = {
    ...group.verify,
    coverage: 'eachUnit',
    empty: 'requireEvidence',
    emptyCss: '.empty,[data-empty="true"]',
  }
  return {
    name: '每行一个',
    fingerprint: group,
    explanation: '按当前行集合逐项核对，自动包含新增行。',
  }
}

export function generate(el: Element) {
  if (isSensitive(el)) throw Error('SENSITIVE_CONTROL')
  const isLink = el.matches('a[href],[role=link]')
  const label = safeText((isLink ? mediaLabel(el) : undefined) ?? accessibleName(el))
  const role = roleOf(el)
  const title = label || role
  const roots = shadowPath(el)
  const action = actionKeys.find((key) => safeAttr(el.getAttribute(key) || ''))
  const context = rowContext(el)
  const css = isLink ? el.localName : controlSelector(el, !!context, action)
  const selector = context
    ? [context.regionCss, attr(context.key, context.value), css].filter(Boolean).join(' ')
    : css
  const region = context?.regionCss
    ? { css: context.regionCss, cardinality: 'one' as const }
    : undefined
  const single: FingerprintV1 = {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    intent: '定位' + (context ? '指定行的' : '') + '「' + title + '」',
    scope: { ...pathOrigin(), roots },
    ...(region && { region }),
    ...(context && {
      units: { css: context.css, unitKey: context.key },
      identity: { kind: 'unitKeyEquals', key: context.key, expected: context.value },
    }),
    target: {
      cardinality: 'one',
      css: [selector],
      must: [{ kind: 'role', equals: role }],
      signals: extractSignals(el, label, action, context?.row),
      exclude: [],
    },
    verify: {
      ready: region ? 'regionVisible' : 'documentReady',
      coverage: context ? 'specifiedUnit' : 'target',
      empty: 'reject',
    },
  }
  if (isLink) {
    const candidates = linkCandidates(el, single, label)
    const fingerprint = candidates[0]?.fingerprint ?? single
    return {
      intent: fingerprint.intent,
      fingerprint,
      candidates,
      summary: '链接，按区域、控件结构和可核验的页面特征定位。',
    }
  }
  const candidates: Candidate[] = [
    {
      name: '指定元素',
      fingerprint: single,
      explanation: context
        ? '按行标识锁定单项，换序后仍核对原对象。'
        : '依靠当前页面、角色和局部特征识别。',
    },
  ]
  if (context) candidates.push(groupCandidate(single, title, context.css, css))
  else {
    const unit = el.parentElement?.closest('tr,article,li,[role=row],[role=listitem]')
    const container = unit?.parentElement
    if (unit && container) {
      const kind = unit.localName
      const siblings = [...container.children].filter((row) => row.localName === kind)
      if (siblings.length > 1) {
        try {
          const regionCss = anchor(container)
          const scoped: FingerprintV1 = {
            ...single,
            region: { css: regionCss, cardinality: 'one' },
            units: { css: kind },
            verify: { ...single.verify, ready: 'regionVisible' },
          }
          candidates.push(groupCandidate(scoped, title, kind, controlSelector(el, true, action)))
        } catch {
          // 多个列表无法区分时不把同名控件跨区域合并。
        }
      }
    }
  }
  return {
    intent: single.intent,
    fingerprint: single,
    candidates,
    summary: '控件角色 ' + role + (context ? '，存在按业务属性区分的行结构' : '，尚未识别重复行'),
  }
}
