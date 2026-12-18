/**
 * @file 同构无语义控件的显式局部位置（Scoped Position）兜底定位器。
 *
 * 上下游位置：
 * - 上游：仅由 `picker/picker.ts`（`pickControl`）在所有语义/结构/行键策略都无法唯一区分单个普通控件时调用，
 *   作为需要用户主动确认的澄清选项（`clarification: { kind: 'ambiguous' }`）。
 * - 下游：依赖 `locator/anchors.ts`、`discovery/controls.ts` 与 `locator/strategies.ts`（`agrees`），
 *   在最多 3 层父级以内寻找带明确 ID/类名/属性锚点的局部容器，同时锁死沿途每层的子元素总数，
 *   确保容器增删节点导致位置漂移时立刻停止匹配而不误屏蔽相邻控件。
 */
import {
  accessibleName,
  roleOf,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import { anchor, shadowPath, simpleClass } from './anchors'
import { isPageSurface, safeText } from '../discovery/controls'
import { agrees, type Candidate } from './strategies'

/**
 * 为无法靠文本或属性消歧的同构普通控件生成严格受限的局部位置候选：
 * - 向上最多回溯 3 层，拒绝 `html`/`body`、整页表面及子元素超过 40 个的大列表；
 * - 沿途每一层附加 `:has(> :last-child:nth-child(N))` 锁定精确子元素个数，再接 `> tag(.cls):nth-of-type(K)`，
 *   使得该容器一旦发生增删元素立即失配而非错位屏蔽旁边的按钮；
 * - 要求最外层锚点容器选择器必须含 `.`、`#` 或 `[`（禁止裸标签名），并额外锁定控件的角色、可见性与名称。
 *
 * @param target 用户点选的同构目标元素
 * @param adapter 本地 DOM 匹配适配器
 * @returns 通过 `agrees` 唯一验证的局部位置候选；条件不满足时返回 `undefined`
 */
// 明确选择当前位置时，限定到独立容器，校验沿途结构和点击对象。
export function scopedPosition(target: Element, adapter: LocalRootAdapter): Candidate | undefined {
  const path: string[] = []
  let child = target
  for (let parent = child.parentElement; parent && path.length < 5; parent = parent.parentElement) {
    if (parent.matches('html,body') || parent.childElementCount > 40) return
    const tag = CSS.escape(child.localName)
    const cls = simpleClass(child)
    const siblings = Array.from(parent.children).filter(
      (item) => item.localName === child.localName,
    )
    // 借助 :has(> :last-child:nth-child(N)) 强制校验父节点直接子元素总数不变，防止前置插入造成索引错位误遮罩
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
    // 区域锚点必须带有显式类名、ID 或属性限定，禁止以裸 div/section 作为位置锚点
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
