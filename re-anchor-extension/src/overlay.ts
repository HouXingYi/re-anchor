import { layoutBounds, popupBounds } from '@re-anchor/matcher'
import type { Mask } from '../../contracts/policy'

type Shape = Element | Element[]

// 同一元素只绘制一次。部分重叠的第二组保留尚未覆盖的单个元素。
function shapes(nodes: Iterable<Element>, groups: Element[][]) {
  const result = new Set<Shape>(nodes)
  for (const group of groups) {
    if (group.length < 2 || !group.every((node) => result.has(node))) continue
    for (const node of group) result.delete(node)
    result.add(group)
  }
  return result
}

// 业务节点不增删 class、样式、监听器或 disabled 属性。效果及轮廓均在闭合组件内绘制。
export function overlay() {
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.setAttribute('inert', '')
  host.style.cssText =
    'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;overflow:hidden!important'
  const shadow = host.attachShadow({ mode: 'closed' })
  let protectedNodes = new Map<Element, Mask>()
  let protectedShapes: Set<Shape> | undefined
  let protectedPopups = new Set<Element>()
  let preview = new Set<Shape>()
  let previewPopups = new Set<Element>()
  let hover: Shape | undefined
  let hoverPopup = false
  let queued = false
  const resize = new ResizeObserver(update)
  const effects: Record<Mask, string> = {
    transparent: 'background:transparent',
    overlay:
      'background:#e5eaf3;color:#40516d;box-shadow:inset 0 0 0 1px #c7d0e0;font:500 13px system-ui;display:grid;place-items:center;overflow:hidden;white-space:nowrap',
    blur: 'backdrop-filter:blur(8px);background:rgba(238,243,255,.32)',
  }
  function paint() {
    queued = false
    const boxes: HTMLDivElement[] = []
    function draw(shape: Shape, style: string, label = false, popup = false) {
      let bounds
      if (Array.isArray(shape)) {
        // 滚动及响应式换行会改变边界。无法确认连续矩形时退回逐项绘制。
        bounds = layoutBounds(shape)
        if (!bounds) {
          for (const node of shape) draw(node, style, label)
          return
        }
      } else {
        if (!shape.isConnected || shape === host) return
        bounds = popup ? popupBounds(shape) : shape.getBoundingClientRect()
      }
      if (!bounds) return
      const { left, top, width, height, bottom, right } = bounds
      if (!width || !height || left > innerWidth || top > innerHeight || bottom < 0 || right < 0)
        return
      const box = document.createElement('div')
      box.style.cssText =
        'position:absolute;pointer-events:none;box-sizing:border-box;border-radius:4px;' + style
      Object.assign(box.style, {
        left: left + 'px',
        top: top + 'px',
        width: width + 'px',
        height: height + 'px',
      })
      if (label && width >= 40 && height >= 16)
        box.textContent = width > 115 ? '此区域已被限制' : '已限制'
      boxes.push(box)
    }
    for (const shape of protectedShapes ?? protectedNodes.keys()) {
      const mask = protectedNodes.get(Array.isArray(shape) ? shape[0] : shape)!
      if (mask !== 'transparent')
        draw(
          shape,
          effects[mask],
          mask === 'overlay',
          !Array.isArray(shape) && protectedPopups.has(shape),
        )
    }
    // 轮廓全部向外绘制，小图标的像素也不被覆盖。白色双边线隔开深浅背景。
    for (const node of preview)
      draw(
        node,
        'box-shadow:0 0 0 1px white,0 0 0 4px #ef4900,0 0 0 5px white',
        false,
        !Array.isArray(node) && previewPopups.has(node),
      )
    if (hover)
      draw(hover, 'box-shadow:0 0 0 1px white,0 0 0 4px #0757ff,0 0 0 5px white', false, hoverPopup)
    shadow.replaceChildren(...boxes)
    if (preview.size || protectedNodes.size || hover) {
      if (!host.isConnected) document.documentElement?.append(host)
    } else host.remove()
  }
  function update() {
    if (!queued && (host.isConnected || protectedNodes.size || preview.size || hover)) {
      queued = true
      requestAnimationFrame(paint)
    }
  }
  function watch(nodes: Map<Element, Mask>, groups: Element[][] = [], popups = new Set<Element>()) {
    for (const node of protectedNodes.keys()) if (!nodes.has(node)) resize.unobserve(node)
    for (const node of nodes.keys()) if (!protectedNodes.has(node)) resize.observe(node)
    protectedNodes = nodes
    protectedShapes = groups.length ? shapes(nodes.keys(), groups) : undefined
    protectedPopups = popups
    update()
  }
  for (const event of ['scroll', 'resize', 'transitionend', 'animationend'])
    addEventListener(event, update, true)
  return {
    host,
    update,
    watch,
    preview(nodes: Element[], groups: Element[][] = [], popups = new Set<Element>()) {
      preview = shapes(nodes, groups)
      previewPopups = popups
      update()
    },
    hover(node?: Shape, popup = false) {
      hover = node
      hoverPopup = popup
      update()
    },
  }
}
