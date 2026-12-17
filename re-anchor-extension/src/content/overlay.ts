/**
 * @file 独立的闭合 Shadow DOM 视觉覆盖层渲染器。
 *
 * 上下游位置：
 * - 上游：由 `content/content.ts` 实例化，并共享给 `content/guards.ts`（屏蔽遮罩/毛玻璃）、
 *   `content/preview.ts`（橙色预览框）和 `picker/picker.ts`（蓝色悬停提示框）。
 * - 下游：使用 `attachShadow({ mode: 'closed' })` 隔离渲染，绝不向业务节点增删 `class`、`style`、
 *   监听器或 `disabled` 属性，同时借助 `ResizeObserver` 与滚动/动画事件自动同步所有覆盖框几何位置。
 */
import { layoutBounds, popupBounds } from '@re-anchor/matcher'
import type { Mask } from '../../../contracts/policy'

/** 单个可绘制图形单元：可以是单个 DOM 元素，也可以是连续矩形卡片组的成员元素数组。 */
type Shape = Element | Element[]

/**
 * 将同属一个连续卡片组且所有成员均仍在待绘制集合中的元素合并为单个数组图形，
 * 以便整块只绘制一个统一遮罩/外框；若组内部分成员已被父级或更强遮罩抢占，则放弃合并并保留其余未覆盖成员逐项绘制。
 *
 * @param nodes 当前待绘制的全部独立元素
 * @param groups 候选的连续卡片组成员数组列表
 * @returns 合并后的去重图形集合（同一元素最多绘制一次）
 */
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

/**
 * 创建页面唯一的闭合 Shadow 覆盖层控制器，统一调度三层视觉表现：
 * 1. 长期/试用屏蔽层（纯色遮罩 `#e5eaf3` 或毛玻璃 `backdrop-filter: blur(8px)`；透明模式不绘制）；
 * 2. 规则预览外框层（橙色 `#ef4900` 外描边，双白边提升深浅背景对比度）；
 * 3. 点选/定位提示悬停层（蓝色 `#0757ff` 外描边）。
 *
 * @returns 包含宿主节点引用及 `update`、`watch`、`preview`、`hover` 方法的覆盖层控制器
 */
// 业务节点不增删 class、样式、监听器或 disabled 属性。效果及轮廓均在闭合组件内绘制。
export function overlay() {
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.setAttribute('inert', '')
  // 使用 all:initial + 最大 32 位 z-index + pointer-events:none，防止业务样式污染并确保覆盖层本身不截获鼠标事件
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

  /** 三种屏蔽模式对应的内联样式表。 */
  const effects: Record<Mask, string> = {
    transparent: 'background:transparent',
    overlay:
      'background:#e5eaf3;color:#40516d;box-shadow:inset 0 0 0 1px #c7d0e0;font:500 13px system-ui;display:grid;place-items:center;overflow:hidden;white-space:nowrap',
    blur: 'backdrop-filter:blur(8px);background:rgba(238,243,255,.32)',
  }

  /** 在 `requestAnimationFrame` 中一次性测量并重建闭合 Shadow 内的所有定位框，减少布局抖动。 */
  function paint() {
    queued = false
    const boxes: HTMLDivElement[] = []

    /**
     * 测量单个元素或连续卡片组的视口边界，并生成一个定位覆盖 `div`。
     *
     * @param shape 单个元素或连续卡片组
     * @param style 附加视觉样式（遮罩/毛玻璃或描边）
     * @param label 是否在空间足够时展示中文受限提示文案
     * @param popup 是否使用 `popupBounds`（对可滚动悬浮面板裁剪为外层可视框而非内部超长滚动高度）
     */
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
      // 跳过零尺寸或完全位于视口之外的框体，节省 DOM 创建开销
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
      // 遮罩空间至少 40×16px 才显示提示字样；宽度超过 115px 时展示完整文案，避免小按钮文字溢出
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
    // 仅在确有绘制内容时将宿主挂载到 `documentElement`，空闲时彻底移除以保持业务 DOM 洁净
    if (preview.size || protectedNodes.size || hover) {
      if (!host.isConnected) document.documentElement?.append(host)
    } else host.remove()
  }

  /** 将重绘合并到下一动画帧。 */
  function update() {
    if (!queued && (host.isConnected || protectedNodes.size || preview.size || hover)) {
      queued = true
      requestAnimationFrame(paint)
    }
  }

  /**
   * 更新屏蔽层监控集合，并增量维护 `ResizeObserver` 订阅以响应目标尺寸变化。
   *
   * @param nodes 经仲裁后的被屏蔽节点及对应模式
   * @param groups 可整块合并绘制的连续卡片组列表
   * @param popups 需要按可视面板边界绘制的悬浮面板节点集合
   */
  function watch(nodes: Map<Element, Mask>, groups: Element[][] = [], popups = new Set<Element>()) {
    for (const node of protectedNodes.keys()) if (!nodes.has(node)) resize.unobserve(node)
    for (const node of nodes.keys()) if (!protectedNodes.has(node)) resize.observe(node)
    protectedNodes = nodes
    protectedShapes = groups.length ? shapes(nodes.keys(), groups) : undefined
    protectedPopups = popups
    update()
  }

  // 在捕获阶段监听全页滚动、窗口缩放及 CSS 过渡/动画结束，及时重对齐覆盖框
  for (const event of ['scroll', 'resize', 'transitionend', 'animationend'])
    addEventListener(event, update, true)

  return {
    host,
    update,
    watch,
    /** 更新橙色预览外框集合（支持单元素、卡片组整块与悬浮面板）。 */
    preview(nodes: Element[], groups: Element[][] = [], popups = new Set<Element>()) {
      preview = shapes(nodes, groups)
      previewPopups = popups
      update()
    },
    /** 更新蓝色点选/定位提示外框（传 `undefined` 清除）。 */
    hover(node?: Shape, popup = false) {
      hover = node
      hoverPopup = popup
      update()
    },
  }
}
