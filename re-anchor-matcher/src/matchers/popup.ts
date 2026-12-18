/**
 * @fileoverview 悬浮面板（Popup / Popover）锚点定位、裁剪边界计算与安全面守卫模块。
 *
 * 本文件职责：
 * - `locatePopup`：在面板尚未打开或已挂载时解析触发器与悬浮面板之间的 `container`（局部公共容器）
 *   或 `idref`（`aria-controls`/`aria-owns`/`popovertarget`）绑定关系，并精确区分关闭、锚点变更与歧义。
 * - `popupBounds`：沿 Shadow DOM 扁平祖先链（composed parent）逐层计算元素与文档视口及所有
 *   裁剪型滚动容器（`overflow: auto/hidden/clip/scroll/overlay`）的交集，得到真实可见尺寸。
 * - `isExcludedPopupSurface` / `isPopupPanel`：拦截模态框、遮罩层、登录/二维码/验证码/支付类敏感面、
 *   含敏感输入控件（密码、文件上传、OTP、信用卡）的面板以及占满视口的超大浮层。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `src/core/resolve.ts` 在悬浮规则评估前置阶段调用；同时四个函数全部经 `src/index.ts`
 *   对外导出供采集侧与测试复用同一套安全与裁剪逻辑。
 * - 下游：依赖 `src/dom/dom.ts`（`visible`）和 `src/types.ts`（`DomRoot`、`PopupAnchor`）。
 */

import { visible } from '../dom/dom.js'
import type { DomRoot, PopupAnchor } from '../types.js'

/** 悬浮面板关系解析结果；当存在 `reason` 时说明面板未就绪、锚点失效或存在多重歧义 */
type PopupLocation = {
  /** 唯一命中的触发器元素（即使面板尚未挂载也会返回，供观察器监听悬停/焦点事件） */
  trigger?: Element
  /** 唯一命中且通过关系核验的悬浮面板元素 */
  panel?: Element
  /** `container` 模式下唯一命中的局部公共容器元素 */
  container?: Element
  /** 定位未完成时的原因码：面板关闭、锚点关系失效、或触发器/容器/面板不唯一 */
  reason?: 'POPUP_CLOSED' | 'POPUP_ANCHOR_CHANGED' | 'POPUP_AMBIGUOUS'
}

/**
 * 解析触发器与悬浮面板之间记录的锚点关系（即使站点尚未挂载面板 DOM 也会返回已找到的 `trigger`/`container`）。
 *
 * 核验要点：
 * - 触发器必须全根唯一；
 * - `container` 关系：公共容器必须唯一、不可为 `html/body/main/nav/header` 等大骨架容器、不可等于触发器/面板、
 *   且必须同时包含触发器与面板；
 * - `idref` 关系：面板必须拥有全根唯一的 `id`，且触发器的 `aria-controls`/`aria-owns`/`popovertarget`
 *   空白分词列表中显式引用了该 `id`；
 * - 无论哪种关系，触发器与面板均不得存在包含关系（防止把容器自身误当悬浮面板）。
 *
 * @param root 当前生效的文档根
 * @param anchor 悬浮面板锚点配置
 * @param panelCss 悬浮面板自身的选择器（来自 `region.css`）
 * @returns 关系节点及可选的失败 `reason`
 */
export function locatePopup(root: DomRoot, anchor: PopupAnchor, panelCss: string): PopupLocation {
  const triggers = root.querySelectorAll(anchor.triggerCss)
  if (triggers.length !== 1)
    return { reason: triggers.length ? 'POPUP_AMBIGUOUS' : 'POPUP_ANCHOR_CHANGED' }
  const trigger = triggers[0]
  let container: Element | undefined
  if (anchor.relation === 'container') {
    const containers = root.querySelectorAll(anchor.containerCss)
    if (containers.length !== 1)
      return { trigger, reason: containers.length ? 'POPUP_AMBIGUOUS' : 'POPUP_ANCHOR_CHANGED' }
    container = containers[0]
    // 禁止使用顶层页面骨架充当“局部公共容器”，避免把页面上任意不相关浮层与触发器错误关联
    if (
      container === trigger ||
      container.matches('html,body,main,nav,header') ||
      !container.contains(trigger)
    )
      return { trigger, reason: 'POPUP_ANCHOR_CHANGED' }
  }

  const panels = root.querySelectorAll(panelCss)
  // 面板尚未挂载时判为 `POPUP_CLOSED`（等待打开），出现多个面板则判 `POPUP_AMBIGUOUS`
  if (panels.length !== 1)
    return { trigger, container, reason: panels.length ? 'POPUP_AMBIGUOUS' : 'POPUP_CLOSED' }
  const panel = panels[0]
  const idrefMatch = () => {
    const ids = ['aria-controls', 'aria-owns', 'popovertarget'].flatMap(
      (name) => trigger.getAttribute(name)?.trim().split(/\s+/).filter(Boolean) ?? [],
    )
    if (panel.id && ids.includes(panel.id)) {
      return root.querySelectorAll('#' + CSS.escape(panel.id)).length === 1
    }
    // 兼容 Portal 弹层外壳（如组件库下拉面板）：触发器的 aria-controls/aria-owns 指向面板内部唯一的 listbox/menu 节点
    return ids.some((id) => {
      const hits = root.querySelectorAll('#' + CSS.escape(id))
      return (
        hits.length === 1 &&
        panel.contains(hits[0]) &&
        hits[0].matches('[role=listbox],[role=menu],[popover]')
      )
    })
  }
  const related = container ? container !== panel && container.contains(panel) : idrefMatch()
  if (!related || panel.contains(trigger) || trigger.contains(panel))
    return { trigger, container, reason: 'POPUP_ANCHOR_CHANGED' }
  return { trigger, panel, container }
}

/**
 * 禁止自动化/匹配触碰的敏感表单控件选择器（密码、本地文件、验证码、支付卡信息）。
 * 豁免非密码类型的 ARIA `combobox`（许多 UI 组件库为抑制浏览器自动填充会在下拉检索框上设置 `autocomplete="new-password"`）。
 */
const protectedInput =
  'input[type=password],input[type=file],[autocomplete*=password i]:not([role=combobox][autocomplete="new-password" i]:not([type=password])),' +
  '[autocomplete=one-time-code i],[autocomplete^="cc-" i]'

/** 模态对话框、告警对话框与惰性遮罩选择器 */
const modal = 'dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[inert]'

/**
 * 敏感浮层或全屏遮罩的语义命名特征正则（按词边界/下划线/连字符切分，忽略大小写）。
 * 用于识别登录框、二维码认证、人机校验、支付弹窗与全局模态遮罩。
 */
const protectedName =
  /(?:^|[\s_-])(?:modal|mask|overlay|backdrop|login|log-in|signin|sign-in|qrcode|qr-code|auth|captcha|payment)(?:$|[\s_-])/i

/**
 * 检查单个元素的 `id`、`class` 与 `aria-label` 是否命中敏感/受保护浮层命名规则。
 *
 * @param element 待检查的触发器、面板或面板近邻祖先元素
 * @returns 若命中敏感命名则返回 `true`（应拒绝作为普通悬浮面放行）
 */
export function isExcludedPopupSurface(element: Element): boolean {
  const labels = [element.id, element.getAttribute('class'), element.getAttribute('aria-label')]
    .filter(Boolean)
    .join(' ')
  return protectedName.test(labels)
}

/** 会对后代产生内容区域裁剪的 CSS `overflow` 取值集合 */
const clipsOverflow = new Set(['auto', 'hidden', 'clip', 'scroll', 'overlay'])

/**
 * 计算悬浮面与所有相关滚动裁剪视口（scrollport）及浏览器文档视口求交后的真实可见矩形。
 *
 * 为什么不能只看 `getBoundingClientRect()`：
 * 许多下拉菜单内部列表内容高达数千像素，外层套有固定高度（如 `62vh`）的 `overflow: auto` 滚动容器；
 * 若直接用元素自身的 `offsetHeight`/`rect.height` 校验面积上限，会把正常长下拉菜单误判为全屏遮罩。
 * 因此必须逐层沿扁平树祖先求交，还原用户屏幕上真正可见的面板区域。
 *
 * @param element 目标悬浮面板元素
 * @returns 可见交集矩形 `{ left, top, right, bottom, width, height }`；无视口或完全被裁出视口时返回 `undefined`
 */
export function popupBounds(element: Element) {
  const view = element.ownerDocument.defaultView
  if (!view) return
  const bounds = element.getBoundingClientRect()
  // 先与浏览器文档视口求交
  let left = Math.max(0, bounds.left)
  let top = Math.max(0, bounds.top)
  let right = Math.min(view.innerWidth, bounds.right)
  let bottom = Math.min(view.innerHeight, bounds.bottom)

  let child = element
  for (let parent = composedParent(child); parent; parent = composedParent(parent)) {
    const position = view.getComputedStyle(child).position
    // 绝对/固定定位元素可能会逃逸位于其自身与包含块（containing block）之间的普通滚动容器，
    // 因此直接跳转到 `offsetParent`；`fixed` 且无 `offsetParent` 说明相对视口定位，不再受其他祖先裁剪。
    if (position === 'absolute' || position === 'fixed') {
      const block = child instanceof HTMLElement ? child.offsetParent : null
      if (block && block !== parent) parent = block
      else if (position === 'fixed' && !block) break
    }
    child = parent
    // 顶层 `html`/`body` 的视口边界已在循环前处理，跳过避免重复裁剪
    if (parent.matches('html,body')) continue
    const style = view.getComputedStyle(parent)
    const horizontal = clipsOverflow.has(style.overflowX)
    const vertical = clipsOverflow.has(style.overflowY)
    if (!horizontal && !vertical) continue
    const rect = parent.getBoundingClientRect()
    // 若裁剪祖先应用了 CSS 缩放变换，按 `rect / offset` 换算 `clientLeft`/`clientWidth` 到视口坐标系
    const scaleX =
      parent instanceof HTMLElement && parent.offsetWidth ? rect.width / parent.offsetWidth : 1
    const scaleY =
      parent instanceof HTMLElement && parent.offsetHeight ? rect.height / parent.offsetHeight : 1
    const clipLeft = rect.left + parent.clientLeft * scaleX
    const clipTop = rect.top + parent.clientTop * scaleY
    if (horizontal) {
      left = Math.max(left, clipLeft)
      right = Math.min(right, clipLeft + parent.clientWidth * scaleX)
    }
    if (vertical) {
      top = Math.max(top, clipTop)
      bottom = Math.min(bottom, clipTop + parent.clientHeight * scaleY)
    }
  }
  return right > left && bottom > top
    ? { left, top, right, bottom, width: right - left, height: bottom - top }
    : undefined
}

/**
 * 获取元素在渲染扁平树（Composed / Flat Tree）中的父元素：
 * 优先取分配到的 `<slot>`，再取常规 `parentElement`，跨 ShadowRoot 边界时跳至 `host`。
 */
function composedParent(element: Element) {
  return element.assignedSlot ?? element.parentElement ?? (element.getRootNode() as ShadowRoot).host
}

/**
 * 综合判定候选面板在规则运行时是否仍是“可见、尺寸有界且非敏感/非模态”的合法悬浮面板。
 *
 * 安全阈值说明：
 * - 禁止匹配 `html`/`body`/`main` 或任何嵌套在/包含模态框与敏感输入（密码、上传、验证码、卡号）的面板；
 * - 检查面板自身及向上最多 4 层祖先（合计 5 层）是否命中敏感命名；
 * - 真实可见裁剪尺寸必须严格小于视口宽度的 68% 且小于视口高度的 85%，防止全屏弹窗或整页抽屉伪装成轻量浮层。
 *
 * @param panel 已通过 `locatePopup` 定位的候选悬浮面板元素
 * @returns 是否通过全部悬浮面板安全与尺寸校验
 */
export function isPopupPanel(panel: Element): boolean {
  if (
    panel.matches('html,body,main') ||
    panel.closest(modal + ',' + protectedInput) ||
    panel.querySelector(modal + ',' + protectedInput) ||
    !visible(panel)
  )
    return false
  for (let el: Element | null = panel, depth = 0; el && depth < 5; el = el.parentElement, depth++) {
    if (isExcludedPopupSurface(el)) return false
  }
  const view = panel.ownerDocument.defaultView
  // 无浏览器视口的静态文档测试环境跳过视口比例限制
  if (!view) return true
  const bounds = popupBounds(panel)
  return (
    !!bounds && bounds.width < view.innerWidth * 0.68 && bounds.height < view.innerHeight * 0.85
  )
}
