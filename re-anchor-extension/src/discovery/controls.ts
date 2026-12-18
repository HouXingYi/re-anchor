/**
 * @file 控件识别、敏感输入保护、文本脱敏、指针按钮推断与页面整页背景面判定工具集。
 *
 * 上下游位置：
 * - 上游：仅依赖 `discovery/landmarks.ts`。
 * - 下游：几乎被整个扩展（`content/evidence.ts`、`picker/*`、`discovery/*`、`locator/*`）广泛调用，
 *   是“安全脱敏边界 + 交互控件识别边界”的底层基石。
 */
import { landmarkSelector } from './landmarks'

/**
 * 将文本压缩空白并截断至 120 字符，同时把 URL、邮箱、6 位以上连续数字（手机号/订单号/验证码等）
 * 以及常见凭据键值对替换为 `[脱敏]`，避免敏感业务数据进入索引、指纹意图或诊断日志。
 *
 * @param value 原始文本
 * @returns 脱敏且适合展示/比对的短文本
 */
export const safeText = (value: string) =>
  value
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 120)
    .replace(
      /(?:(?:https?:)?\/\/|www\.)\S+|[\w.+-]+@[\w.-]+|\d{6,}|(?:token|password|cookie|bearer|secret|signature|access[-_]?key|密码|验证码|口令)\s*[:=：]?\s*\S*/gi,
      '[脱敏]',
    )

/**
 * 敏感输入与凭据控件保护谓词：
 * 拦截密码框、文件上传框、一次性验证码（`one-time-code`）、信用卡（`cc-*`）自动填充控件，
 * 以及在 `id`/`name`/`autocomplete`/`placeholder`/`aria-label` 中带有密码/令牌/验证码/支付等敏感词的节点。
 * 命中后全面禁止点选采集、发现收录、浮层关联与静态快照复制。
 *
 * @param el 待检查元素
 * @returns 是否属于受保护的敏感控件
 */
/**
 * 仅豁免非密码类型且显式写成 `autocomplete="new-password"` 的 ARIA 组合框
 * （部分组件库以此抑制浏览器历史自动填充）；`autocomplete="current-password"` 等明确登录凭据语义仍严格拦截。
 */
const benignComboboxAutofill = (el: Element) =>
  el.matches('[role=combobox][autocomplete="new-password" i]:not([type=password])')

export const isSensitive = (el: Element) =>
  !!el.closest(
    'input[type=password],input[type=file],[autocomplete*=password i]:not([role=combobox][autocomplete="new-password" i]:not([type=password])),[autocomplete=one-time-code i],[autocomplete^="cc-" i]',
  ) ||
  /pass(word|wd)?|token|secret|captcha|credential|otp|密码|验证码|支付|信用卡/i.test(
    [
      'id',
      'name',
      ...(benignComboboxAutofill(el) ? [] : ['autocomplete']),
      'placeholder',
      'aria-label',
    ]
      .map((k) => el.getAttribute(k))
      .join(' '),
  )

/** 原生可交互控件与标准 ARIA 交互角色选择器。 */
export const interactive =
  'button,a[href],input,textarea,select,summary,[role=link],[role=button],[role=combobox],[role=option],[role=tab],[role=menuitem],[contenteditable=true]'

/** 具有明确动作语义的自定义控件选择器（不含仅用于提示的 `div[title]`/`span[title]`）。 */
export const actionableCustomControl =
  '[onclick],[role=checkbox],[role=switch],[data-action],[data-command],[tabindex="0"]'

/** 业务网页中常见的自定义交互控件特征选择器（如绑定 `onclick`/`data-action`/`tabindex="0"` 或带静态提示的图标按钮）。 */
export const customControl = actionableCustomControl + ',div[title],span[title]'

/** 页面一级主标题选择器（用于将页面主标题与普通榜单/模块标题区分处理）。 */
export const primaryHeading = 'h1,[role=heading][aria-level="1"]'

/** 识别类名中独立按钮词元（`btn` / `button`）的词边界正则。 */
export const buttonToken = /(?:^|[\s_-])(?:btn|button)(?:$|[\s_-])/i

/**
 * 判断元素尺寸是否属于紧凑型单个按钮/触发器（宽高在 `0..560` × `0..120px` 内），
 * 排除整块内容卡片或大容器被误认为可点击按钮。
 *
 * @param rect 元素外接矩形
 * @returns 是否符合紧凑控件尺寸阈值
 */
function compact(rect: DOMRect) {
  return rect.width > 0 && rect.width <= 560 && rect.height > 0 && rect.height <= 120
}

/**
 * 基于 `cursor: pointer` 样式推断无语义标签（如 `div`/`span`/`i`）的自定义按钮外层：
 * - CSS `cursor: pointer` 会被子元素继承，因此强制要求其父元素不能也是 `cursor: pointer`，只取最外层独立边界；
 * - 排除已有 `[role]`、已处于交互控件/主标题/inert 内部、内部嵌套交互控件或超出视口/非紧凑尺寸的节点。
 *
 * @param el 候选元素
 * @returns 是否属于独立的可点击自定义图标/文本按钮
 */
export function pointerButton(el: Element) {
  const view = el.ownerDocument.defaultView
  if (!view || !(el instanceof HTMLElement)) return false
  const style = view.getComputedStyle(el)
  if (style.cursor !== 'pointer' || style.pointerEvents === 'none') return false
  if (
    el.matches('[role]') ||
    el.closest(interactive + ',' + customControl + ',' + primaryHeading + ',[inert]') ||
    el.querySelector(interactive + ',[onclick],[data-action],[data-command]') ||
    (el.parentElement && view.getComputedStyle(el.parentElement).cursor === 'pointer')
  )
    return false
  const rect = el.getBoundingClientRect()
  return (
    compact(rect) &&
    rect.bottom > 0 &&
    rect.top < view.innerHeight &&
    rect.right > 0 &&
    rect.left < view.innerWidth
  )
}

/**
 * 为无文字的纯图标自定义按钮推断可读名称：
 * 在所属 `form`/`[role=search]` 或直接父容器内寻找紧邻的输入框（垂直投影重叠且水平间距 `<= 48px`），
 * 依此区分为“搜索按钮”“输入框旁的图标按钮”或兜底的“图标按钮”。
 *
 * @param el 无无障碍名称的自定义按钮
 * @returns 面向发现列表展示的中文功能名称
 */
export function iconButtonName(el: Element) {
  const area = el.closest('form,[role=search]') ?? el.parentElement
  if (!area || area.matches('body,html')) return '图标按钮'
  const field = area.querySelector(
    'input[type=search],[role=searchbox],input[type=text],input:not([type])',
  )
  if (!field || isSensitive(field)) return '图标按钮'
  const box = el.getBoundingClientRect(),
    input = field.getBoundingClientRect()
  // 要求与输入框在垂直方向有交叠且水平距离不超过 48px，避免把表单远处的其他图标按钮误标为搜索按钮
  if (
    !input.width ||
    box.top >= input.bottom ||
    box.bottom <= input.top ||
    Math.max(input.left - box.right, box.left - input.right) > 48
  )
    return '图标按钮'
  if (
    field.matches('input[type=search],[role=searchbox]') ||
    area.matches('[role=search]') ||
    /(?:^|[\s_-])search(?:$|[\s_-])/i.test(el.className)
  )
    return '搜索按钮'
  return '输入框旁的图标按钮'
}

/**
 * 从用户实际点中的最内层叶子元素（如图标 `<i>`、`<img>`、`<span>`）解析出真正可操作的控件：
 * 1. 先向最近的标准交互控件或自定义控件归并；若无，则沿连续 `cursor: pointer` 祖先提升到按钮外壳；
 * 2. 随后仅当父包装层与当前控件位置尺寸重合（误差 `<= 1px`，或带边框父节点的内框完全贴合）且
 *    不含其他可见/交互兄弟或非空文本节点时，才向上合并到该透明包装层。
 *
 * @param original 指针或点击事件命中的原始叶子元素
 * @returns 规范化后的默认操作目标元素
 */
/**
 * 若点击落在复合下拉框（如含单一 `[role=combobox]` 与下拉箭头图标的紧凑组件外壳）内部，
 * 向上归并到紧包该唯一组合框的紧凑组件容器（`<= 560×120`），避免停留在微小箭头图标或内部隐形输入框上。
 */
function compositeCombobox(original: Element) {
  const host = original.closest('[role=combobox]')
  // 点击落在组合框之外的任何独立交互或自定义动作控件（如相邻 switch/checkbox/button）上时，绝不跨控件归并到旁边的组合框
  if (!host && original.closest(interactive + ',' + actionableCustomControl)) return
  let candidate: Element | undefined
  for (
    let el = host?.parentElement ?? original.parentElement, depth = 0;
    el && depth < 4;
    el = el.parentElement, depth++
  ) {
    if (
      el.matches('body,html,main,nav,header,footer,form,section,article,table,tr,li,[inert]') ||
      isPageSurface(el) ||
      isSensitive(el)
    )
      break
    const rect = el.getBoundingClientRect()
    if (!compact(rect)) break
    const boxes = el.querySelectorAll('[role=combobox]')
    if (boxes.length !== 1) {
      if (boxes.length > 1) break
      continue
    }
    const combo = boxes[0]
    // 候选容器除该唯一组合框外不得包含任何其他原生或自定义动作控件（防止吞掉工具栏里的相邻开关或按钮）
    const hasForeignControl = Array.from(
      el.querySelectorAll(interactive + ',' + actionableCustomControl),
    ).some((node) => node !== combo && !combo.contains(node))
    if (hasForeignControl) break
    candidate = el
  }
  return candidate
}

/** 禁止将已命中的原生交互控件（如 `<a>`、`<button>`）向同边界文本修饰、标题或列表项标签上提，以免丢失交互语义。 */
const semanticNonControlWrapper =
  'b,strong,i,em,u,s,small,mark,sub,sup,h1,h2,h3,h4,h5,h6,li,p,dt,dd'

export function clickable(original: Element) {
  const combobox = compositeCombobox(original)
  if (combobox) return combobox
  const control = original.closest(interactive) ?? original.closest(customControl)
  let current = control ?? original
  if (!control && getComputedStyle(current).cursor === 'pointer') {
    while (
      current.parentElement &&
      !current.parentElement.matches('body,html,main') &&
      !current.parentElement.querySelector(interactive + ',' + customControl) &&
      getComputedStyle(current.parentElement).cursor === 'pointer'
    )
      current = current.parentElement
  }
  const bounds = current.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return current
  const keepInteractiveSemantics = !!control && control.matches(interactive)
  while (current.parentElement) {
    const wrapper = current.parentElement
    if (
      wrapper.matches('body,html,main,[inert]') ||
      (keepInteractiveSemantics && wrapper.matches(semanticNonControlWrapper)) ||
      isPageSurface(wrapper) ||
      isSensitive(wrapper) ||
      [...wrapper.childNodes].some((child) => child.nodeType === 3 && child.textContent?.trim())
    )
      break
    const rect = wrapper.getBoundingClientRect()
    const sameBox =
      Math.abs(rect.left - bounds.left) <= 1 &&
      Math.abs(rect.top - bounds.top) <= 1 &&
      Math.abs(rect.width - bounds.width) <= 1 &&
      Math.abs(rect.height - bounds.height) <= 1
    // 有边框的父节点比内容框略大，仍要求左上角与实际内容重合。
    const fitsInside =
      current instanceof HTMLElement &&
      current.offsetWidth === wrapper.clientWidth &&
      current.offsetHeight === wrapper.clientHeight &&
      Math.abs(rect.left + wrapper.clientLeft - bounds.left) <= 1 &&
      Math.abs(rect.top + wrapper.clientTop - bounds.top) <= 1
    if (!sameBox && !fitsInside) break
    if (
      [...wrapper.children].some(
        (sibling) =>
          sibling !== current &&
          (sibling.getClientRects().length ||
            sibling.matches(interactive) ||
            sibling.querySelector(interactive)),
      )
    )
      break
    current = wrapper
  }
  return current
}

/**
 * 校验并提取 `<svg><path d="...">` 中的纯几何绘制路径字符串（长度 `1..480`），
 * 仅允许标准 SVG 路径指令字符与数字，确保静态快照与无文字图标定位不带入任何脚本或外部引用。
 *
 * @param path SVG `<path>` 元素
 * @returns 合法的 `d` 属性字符串；不合法则返回 `undefined`
 */
export function iconPath(path: Element) {
  const d = path.getAttribute('d')?.trim()
  return d && /^[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE+.,\s-]{1,480}$/.test(d) ? d : undefined
}

/** 识别弹窗/遮罩/蒙层等整页阻挡面的词元正则。 */
const surfaceToken = /(?:^|[\s_-])(?:popover|mask|backdrop|overlay|modal)(?:$|[\s_-])/i

/** 识别组件库中明确声明为浮层触发入口的类名（如 `el-popover__reference`、`kit-popover-trigger`）。 */
const triggerToken = /(?:^|[\s_-])popover[_-]+(?:reference|trigger)(?=\s|$)/gi

/**
 * 识别因组件库命名习惯在类名中带有 `popover` 前缀的独立触发按钮，将其从遮罩/浮层本体黑名单中豁免。
 * 严格要求剥离触发词元后不再含遮罩词元、不含内部交互子控件、满足紧凑尺寸（`560×120`）且具备可点击特征。
 *
 * @param el 候选触发按钮元素
 * @returns 是否属于允许独立定位的浮层触发控件
 */
export function popoverTrigger(el: Element) {
  const labels = el.id + ' ' + el.className
  const rest = labels.replace(triggerToken, ' ')
  if (rest === labels || surfaceToken.test(rest)) return false
  if (
    el.matches('[popover],[role=tooltip],[role=menu],[role=dialog],[aria-modal=true]') ||
    el.querySelector(interactive) ||
    !compact(el.getBoundingClientRect())
  )
    return false
  const style = getComputedStyle(el)
  return (
    style.pointerEvents !== 'none' &&
    (style.cursor === 'pointer' ||
      buttonToken.test(rest) ||
      el.matches('[tabindex="0"],[onclick],[aria-haspopup]'))
  )
}

/**
 * 判断元素是否属于“整页布局面 / 模态对话框 / 全屏遮罩”，禁止作为采集或区域屏蔽目标：
 * - 直接排除 `html`/`body`、模态框（`dialog`/`[role=dialog]`/`[aria-modal=true]`）及其内部节点；
 * - 命中遮罩词元（`popover`/`mask`/`backdrop`/`overlay`/`modal`）且不属于独立 `popoverTrigger` 的容器；
 * - 几何尺寸同时达到视口宽度 `>= 70%` 且高度 `>= 55%` 的大面积布局容器，防止一次误选遮挡整张页面。
 *
 * @param el 待检查元素
 * @returns 若属于禁止直接采选的整页/遮挡表面则返回 `true`
 */
// 点击时只信任实际事件目标。鼠标移动后可能突然出现登录弹层，不能沿用悬停对象。
export function isPageSurface(el: Element) {
  if (el.matches('html,body')) return true
  if (el.matches(interactive)) return false
  if (el.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]')) return true
  if (!el.matches(landmarkSelector + ',div,main,form') && !el.localName.includes('-')) return false
  if (surfaceToken.test(el.id + ' ' + el.className)) return !popoverTrigger(el)
  const rect = el.getBoundingClientRect()
  // 宽 >= 视口 70% 且高 >= 视口 55% 视为整页级布局外壳，禁止直接当成业务区域采集
  return rect.width >= innerWidth * 0.7 && rect.height >= innerHeight * 0.55
}
