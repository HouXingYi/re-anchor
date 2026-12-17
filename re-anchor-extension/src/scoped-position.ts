import {
  accessibleName,
  roleOf,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import { anchor, shadowPath, simpleClass } from './anchors'
import { isPageSurface, safeText } from './controls'
import { agrees, type Candidate } from './strategies'

/** 明确选择当前位置时，限定到独立容器，校验沿途结构和点击对象。 */
export function scopedPosition(target: Element, adapter: LocalRootAdapter): Candidate | undefined {
  const path: string[] = []
  let child = target
  for (let parent = child.parentElement; parent && path.length < 3; parent = parent.parentElement) {
    if (parent.matches('html,body') || parent.childElementCount > 40) return
    const tag = CSS.escape(child.localName)
    const cls = simpleClass(child)
    const siblings = Array.from(parent.children).filter(
      (item) => item.localName === child.localName,
    )
    const parentCount = ':has(> :last-child:nth-child(' + parent.childElementCount + '))'
    path.unshift(
      parentCount +
        ' > ' +
        tag +
        (cls ? '.' + CSS.escape(cls) : '') +
        ':nth-of-type(' +
        (siblings.indexOf(child) + 1) +
        ')',
    )
    child = parent
    if (isPageSurface(parent)) return
    let regionCss: string
    try {
      regionCss = anchor(parent)
    } catch {
      continue
    }
    if (!/[.#\[]/.test(regionCss)) continue
    const css = regionCss + path.join('')
    const name = accessibleName(target)
    const role = roleOf(target)
    const must: FingerprintV1['target']['must'] = [
      { kind: 'self', css },
      { kind: 'visible', equals: true },
      { kind: 'role', equals: role },
    ]
    if (name && name === safeText(name)) must.push({ kind: 'name', equals: name })
    const fingerprint: FingerprintV1 = {
      schemaVersion: 1,
      enginePolicy: 'dom-v1',
      mode: 'specific',
      intent: '按当前区域内的位置定位所选元素',
      scope: { origin: location.origin, pathPrefix: location.pathname, roots: shadowPath(parent) },
      region: { css: regionCss, cardinality: 'one' },
      target: { cardinality: 'one', css: [css], must, exclude: [], signals: [] },
      verify: { ready: 'regionVisible', coverage: 'target', empty: 'reject' },
    }
    const candidate = {
      fingerprint,
      count: 1,
      name: '当前区域内的位置',
      explanation: '按页面结构定位这个位置。区域结构改变或控件特征不符时停止匹配。',
    }
    if (agrees(candidate, adapter, new Set([target]))) return candidate
  }
}
