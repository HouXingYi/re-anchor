import type { Mask } from '../../contracts/policy'

// 业务节点不增删 class、样式、监听器或 disabled 属性。效果及轮廓均在闭合组件内绘制。
export function overlay() {
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.setAttribute('inert', '')
  host.style.cssText =
    'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;overflow:hidden!important'
  const shadow = host.attachShadow({ mode: 'closed' })
  let protectedNodes = new Map<Element, Mask>()
  let preview: Element[] = []
  let hover: Element | undefined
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
    function draw(el: Element, style: string, label = false) {
      if (!el.isConnected || el === host) return
      const { left, top, width, height, bottom, right } = el.getBoundingClientRect()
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
    for (const [el, mask] of protectedNodes)
      if (mask !== 'transparent') draw(el, effects[mask], mask === 'overlay')
    // 轮廓全部向外绘制，小图标的像素也不被覆盖。白色双边线隔开深浅背景。
    for (const node of preview)
      draw(node, 'box-shadow:0 0 0 1px white,0 0 0 4px #ef4900,0 0 0 5px white')
    if (hover) draw(hover, 'box-shadow:0 0 0 1px white,0 0 0 4px #0757ff,0 0 0 5px white')
    shadow.replaceChildren(...boxes)
    if (preview.length || protectedNodes.size || hover) {
      if (!host.isConnected) document.documentElement?.append(host)
    } else host.remove()
  }
  function update() {
    if (!queued && (host.isConnected || protectedNodes.size || preview.length || hover)) {
      queued = true
      requestAnimationFrame(paint)
    }
  }
  function watch(nodes: Map<Element, Mask>) {
    for (const node of protectedNodes.keys()) if (!nodes.has(node)) resize.unobserve(node)
    for (const node of nodes.keys()) if (!protectedNodes.has(node)) resize.observe(node)
    protectedNodes = nodes
    update()
  }
  for (const event of ['scroll', 'resize', 'transitionend', 'animationend'])
    addEventListener(event, update, true)
  return {
    host,
    update,
    watch,
    preview(nodes: Element[]) {
      preview = nodes
      update()
    },
    hover(node?: Element) {
      hover = node
      update()
    },
  }
}
