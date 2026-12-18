/**
 * @file 悬浮面板（Popover / Dropdown / Flyout / Hover Panel）识别与触发器关联解析器。
 *
 * 上下游位置：
 * - 上游：由 `picker/picker.ts`（悬停高亮、点击、F8 快捷键与发现展开浮层）和 `picker/popup-evidence.ts`
 *   （展开取证与重开复验）调用。
 * - 下游：依赖 `@re-anchor/matcher` 的浮层几何与排除面判断、`locator/anchors.ts` 生成唯一锚点选择器，
 *   以及 `discovery/controls.ts`、`discovery/links.ts`、`discovery/regions.ts` 执行敏感控件过滤。
 */
import {
  isPopupPanel,
  isExcludedPopupSurface,
  matchesFeature,
  popupBounds,
  visible,
  type DomRoot,
  type FingerprintV1,
} from '@re-anchor/matcher'
import { anchor, attr, shadowPath, simpleClass } from '../locator/anchors'
import {
  customControl,
  interactive,
  isSensitive,
  pointerButton,
  popoverTrigger,
  safeText,
} from '../discovery/controls'
import { publicDestination } from '../discovery/links'
import { protectedControls } from '../discovery/regions'

/** 用于识别常见浮层语义类名/ID 的词边界正则。 */
const popupName =
  /(?:^|[\s_-])(?:popover|popper|popup|dropdown|flyout|menu|hover-panel)(?:$|[\s_-])/i

/** 可作为浮层触发入口的标准交互、组合框与自定义控件选择器。 */
const triggerSelector =
  'button,a[href],[role=button],[role=link],[role=combobox],[aria-haspopup],' + customControl

/** WAI-ARIA 与 HTML Popover API 声明“触发器 -> 面板 ID”映射的标准属性列表。 */
const relations = ['aria-controls', 'aria-owns', 'popovertarget']

/** 已通过几何、敏感性与唯一选择器校验的“悬浮面板 + 触发器”绑定结果。 */
export type PopupSelection = {
  /** 悬浮面板外壳元素（定位外框或可滚动容器，而非内部超长虚拟列表）。 */
  panel: Element
  /** 与该浮层唯一关联的触发控件元素。 */
  trigger: Element
  /** 指向面板外壳的唯一 CSS 选择器（同时用作指纹的 `region.css`）。 */
  panelCss: string
  /** 当采用 `idref` 关联时实际被触发器 `aria-controls`/`aria-owns`/`popovertarget` 引用的节点 ID（Portal 弹层下可能位于面板内部）。 */
  controlledId?: string
  /** 写入 `FingerprintV1.target.popup` 的结构化触发关联描述（`idref` 或 `container`）。 */
  popup: NonNullable<FingerprintV1['target']['popup']>
}

/** 拼接元素的 `id`、`class` 与 `aria-label` 用于浮层命名特征检测。 */
function labels(el: Element) {
  return [el.id, el.getAttribute('class'), el.getAttribute('aria-label')].filter(Boolean).join(' ')
}

/**
 * 几何邻近度校验：判断悬浮面板与其触发控件在屏幕上是否相邻且尺寸合理。
 * - 面板可视宽高至少 `32×20px`，排除装饰性小圆点或 1px 占位节点；
 * - 面板与触发器在 X/Y 轴上的最小边缘间距均不得超过 `44px`（覆盖常见的箭头/阴影留白，
 *   同时排除页头另一端毫不相干的其他悬停面板）。
 *
 * @param panel 候选悬浮面板元素
 * @param trigger 候选触发控件元素
 * @returns 二者是否在几何上构成紧密邻接的触发-弹出关系
 */
function near(panel: Element, trigger: Element) {
  const a = popupBounds(panel)
  const b = popupBounds(trigger)
  return (
    !!a &&
    !!b &&
    a.width >= 32 &&
    a.height >= 20 &&
    b.width > 0 &&
    b.height > 0 &&
    Math.max(b.left - a.right, a.left - b.right) <= 44 &&
    Math.max(b.top - a.bottom, a.top - b.bottom) <= 44
  )
}

/**
 * 校验候选悬浮面板本身是否安全、可见且具备可交互内容：
 * - 必须满足 SDK 的 `isPopupPanel` 判定，不能是模态对话框（`dialog`/`aria-modal=true`）；
 * - 面板自身不能是交互控件、被屏蔽或命中敏感输入保护（如密码框、可见文件上传）；
 * - 内部可交互控件数量需在 `1..1024` 之间，且全部控件不得含敏感输入、至少有一个当前可见。
 *
 * @param panel 候选浮层面板元素
 * @param blocked 判断节点是否已被屏蔽的谓词
 * @returns 是否通过面板准入校验
 */
function qualifiedPanel(panel: Element, blocked: (el: Element) => boolean) {
  if (
    !isPopupPanel(panel) ||
    blocked(panel) ||
    isSensitive(panel) ||
    panel.matches(interactive) ||
    panel.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[inert]') ||
    matchesFeature(panel, protectedControls, panel)
  )
    return false
  const controls = panel.querySelectorAll(interactive)
  // 滚动面板可以包含很多屏外条目。对整个面板保留敏感控件检查，
  // 已屏蔽项则在选中具体范围时排除，不连带否决其他独立控件。
  if (controls.length > 1024) return false
  let rendered = false
  for (const control of controls) {
    if (isSensitive(control)) return false
    rendered ||= visible(control)
  }
  if (!rendered) {
    // 兼容虚拟滚动下拉框（如 rc-virtual-list）：无障碍 listbox 节点常为 0×0 隐藏镜像，实际可见项为自定义控件（如 div[title]）
    const custom = panel.querySelectorAll(customControl)
    if (!custom.length || controls.length + custom.length > 1024) return false
    for (const item of custom) {
      if (isSensitive(item)) return false
      rendered ||= visible(item)
    }
  }
  return rendered
}

/**
 * 判断目标节点及其任意后代是否已被屏蔽；用于禁止将包含已屏蔽子项的浮层扩大成整块规则。
 *
 * @param target 面板或面板内目标控件
 * @param blocked 屏蔽状态判断谓词
 * @returns 目标自身或其任意子孙是否处于已屏蔽状态
 */
export function popupBlocked(target: Element, blocked: (el: Element) => boolean) {
  if (blocked(target)) return true
  for (const child of target.querySelectorAll('*')) {
    if (blocked(child)) return true
  }
  return false
}

/**
 * 校验候选触发器与面板的独立性、可见性、非敏感性及几何邻近度。
 * 触发器与面板不得存在包含关系，避免将面板内部按钮误认为触发器。
 *
 * @param panel 悬浮面板元素
 * @param trigger 触发控件元素
 * @returns 是否满足触发器准入条件
 */
function qualifiedTrigger(panel: Element, trigger: Element) {
  return (
    panel !== trigger &&
    !panel.contains(trigger) &&
    !trigger.contains(panel) &&
    visible(trigger) &&
    !isSensitive(trigger) &&
    !isExcludedPopupSurface(trigger) &&
    near(panel, trigger)
  )
}

/**
 * 在同一 DOM 根内反查通过 `aria-controls` / `aria-owns` / `popovertarget`
 * 显式声明指向该面板（或指向 Portal 弹层外壳内部唯一 `[role=listbox]` / `[role=menu]`）的触发器列表。
 *
 * @param panel 候选悬浮面板
 * @returns 命中的触发器数组与对应的受控节点 ID（供 `explicitPopup` 复用）
 */
function explicitTriggers(panel: Element): { triggers: Element[]; controlledId?: string } {
  const root = panel.getRootNode() as DomRoot
  const lookup = (targetId: string) => {
    const id = CSS.escape(targetId)
    return Array.from(
      root.querySelectorAll(relations.map((key) => '[' + key + '~="' + id + '"]').join(',')),
    )
  }
  if (panel.id) {
    const direct = lookup(panel.id)
    if (direct.length) return { triggers: direct, controlledId: panel.id }
  }
  // 兼容 Portal 弹层外壳（如 Ant Design Select 下拉框）：外层定位容器没有 id，但内部含唯一受控 listbox/menu
  if (popupShape(panel) === 3) {
    const inner = Array.from(
      panel.querySelectorAll('[role=listbox][id],[role=menu][id],[popover][id]'),
    )
    if (inner.length === 1 && inner[0].id) {
      const id = inner[0].id
      if (root.querySelectorAll('#' + CSS.escape(id)).length === 1) {
        const indirect = lookup(id)
        if (indirect.length) return { triggers: indirect, controlledId: id }
      }
    }
  }
  return { triggers: [] }
}

/**
 * 为未声明显式 ARIA 关系的悬停浮层寻找独占“触发器 + 浮层”的局部共享包装容器。
 * 严格限定最多向上回溯 3 层、跳过 `html/body/main/nav/header` 以及子元素超过 12 个的宽容器，
 * 且该容器内除当前触发器与浮层外不得再出现其他可见触发控件，防止把整个页头当成关联容器。
 *
 * @param panel 候选悬浮面板
 * @param trigger 最近悬停过的候选触发器
 * @returns 唯一独占这对触发器与面板的局部包装元素；无法唯一确认则返回 `undefined`
 */
function relativeContainer(panel: Element, trigger: Element) {
  // 允许短的包装链，避免把整个页头当成触发控件与弹层之间的关联。
  for (let el = panel.parentElement, depth = 0; el && depth < 3; el = el.parentElement, depth++) {
    if (el.matches('html,body,main,nav,header') || el.childElementCount > 12) return
    if (!el.contains(trigger)) continue
    const local = Array.from(el.querySelectorAll(triggerSelector)).filter(
      (item) =>
        item !== trigger &&
        !trigger.contains(item) &&
        !item.contains(trigger) &&
        !panel.contains(item) &&
        visible(item),
    )
    if (!local.length) return el
    return
  }
}

/**
 * 对候选面板按视觉外壳形态打分（0~3）：
 * - 3：原生 `[popover]` 或 `position: absolute/fixed` 定位外壳（最高优先级）；
 * - 2：实际发生垂直溢出的独立滚动窗口（`overflow-y: auto/scroll/overlay` 且 `scrollHeight > clientHeight`）；
 * - 1：带 `menu`/`listbox` 角色或典型浮层类名；
 * - 0：无明显浮层外壳特征。
 * 同一触发控件下优先选定位外壳或滚动窗口，避免误选内部超长列表。
 *
 * @param panel 候选面板元素
 * @returns 形态优先级分值（0~3）
 */
function popupShape(panel: Element) {
  const style = getComputedStyle(panel)
  if (panel.matches('[popover]') || ['absolute', 'fixed'].includes(style.position)) return 3
  if (
    ['auto', 'scroll', 'overlay'].includes(style.overflowY) &&
    panel.scrollHeight > panel.clientHeight
  )
    return 2
  return panel.matches('[role=menu],[role=listbox]') || popupName.test(labels(panel)) ? 1 : 0
}

/** 构造局部 `tag` 或 `tag.class` 选择器片段。 */
function localSelector(node: Element) {
  const cls = simpleClass(node)
  return CSS.escape(node.localName) + (cls ? '.' + CSS.escape(cls) : '')
}

/** 校验 `css` 在节点所属 DOM 根内唯一且精确命中 `node`，否则抛出 `AMBIGUOUS_ROOT`。 */
function qualifiedCss(node: Element, css: string) {
  const hits = (node.getRootNode() as DomRoot).querySelectorAll(css)
  if (hits.length !== 1 || hits[0] !== node) throw Error('AMBIGUOUS_ROOT')
  return css
}

/**
 * 为存在显式 ARIA / `popovertarget` ID 引用的面板和触发器构造 `idref` 关系描述。
 * 即使面板 ID 带有数字后缀（常规 `anchor()` 会拒绝数字后缀），只要其公开合法且全局唯一，
 * 仍允许作为 `idref` 绑定；后续若站点改发新 ID，回放时会自动拒绝。
 *
 * @param panel 悬浮面板元素
 * @param trigger 显式引用该面板的触发控件
 * @returns 基于 `idref` 关系的 `PopupSelection`
 */
function explicitPopup(panel: Element, trigger: Element, controlledId = panel.id): PopupSelection {
  if (
    !/^[a-z_][\w:-]{0,79}$/i.test(controlledId) ||
    /secret|private|token|password|credential|session|cookie/i.test(controlledId)
  )
    throw Error('AMBIGUOUS_ROOT')
  let panelCss: string
  let triggerCss: string
  try {
    panelCss = anchor(panel)
  } catch {
    // 声明式 ARIA 关联常见带数字后缀或 React useId 下划线前缀的 ID；只要公开且唯一即可用于本关系，若后续 DOM 换号回放会自动拒绝。
    const escapedId = '#' + CSS.escape(controlledId)
    let fallback = escapedId
    if (controlledId !== panel.id) {
      // 沿 panel 到内部受控节点的直接子链构造 :has(> ... > #id)，防止裸 div:has(#id) 同时命中 Portal 挂载父容器
      const controlled = (panel.getRootNode() as DomRoot).getElementById(controlledId)
      const chain: string[] = [escapedId]
      for (
        let cur = controlled?.parentElement;
        cur && cur !== panel && chain.length < 8;
        cur = cur.parentElement
      ) {
        chain.unshift(CSS.escape(cur.localName))
      }
      fallback =
        controlled && panel.contains(controlled) && chain.length < 8
          ? localSelector(panel) + ':has(> ' + chain.join(' > ') + ')'
          : localSelector(panel) + ':has(' + escapedId + ')'
    }
    panelCss = qualifiedCss(panel, fallback)
  }
  try {
    triggerCss = anchor(trigger)
  } catch {
    const id = CSS.escape(controlledId)
    triggerCss = qualifiedCss(
      trigger,
      ':is(' + relations.map((key) => '[' + key + '~="' + id + '"]').join(',') + ')',
    )
  }
  return { panel, trigger, panelCss, controlledId, popup: { triggerCss, relation: 'idref' } }
}

/**
 * 优先使用 `anchor()` 生成全局唯一选择器；失败时退化为在 `scope` 容器内拼接局部标签/类名与公开链接路径。
 *
 * @param node 目标节点（触发器、面板或面板内控件）
 * @param scope 唯一外层容器或面板外壳选择器
 * @returns 通过唯一性校验的选择器字符串
 */
function relativeSelector(node: Element, scope: string) {
  try {
    return anchor(node)
  } catch {
    const path = node.matches('a[href]') ? (publicDestination(node) ?? '') : ''
    const base = scope + ' ' + localSelector(node) + path
    try {
      return qualifiedCss(node, base)
    } catch {
      // 同类下拉选项在面板内常靠静态 title 或 aria-label 区分
      for (const key of ['title', 'aria-label'] as const) {
        const value = node.getAttribute(key)?.trim()
        if (!value || value.length > 80 || safeText(value) !== value) continue
        try {
          return qualifiedCss(node, base + attr(key, value))
        } catch {
          // 存在同名项则继续尝试
        }
      }
      throw Error('AMBIGUOUS_ROOT')
    }
  }
}

/**
 * 为共享独占包装容器的悬停浮层构造 `container` 关系描述。
 *
 * @param panel 悬浮面板元素
 * @param trigger 触发控件元素
 * @param container 独占二者的局部公共包装容器
 * @returns 基于 `container` 关系的 `PopupSelection`
 */
function localPopup(panel: Element, trigger: Element, container: Element): PopupSelection {
  let containerCss: string
  try {
    containerCss = anchor(container)
  } catch {
    const selector = localSelector(container)
    containerCss = qualifiedCss(container, selector + ':has(' + anchor(trigger) + ')')
  }
  const triggerCss = relativeSelector(trigger, containerCss)
  const panelCss = relativeSelector(panel, containerCss)
  return { panel, trigger, panelCss, popup: { triggerCss, relation: 'container', containerCss } }
}

/**
 * 从当前命中叶子节点沿父链向上（最多 20 层，遇 `html/body/main` 终止）寻找最高优先级的有效悬浮面板。
 * - 显式 ARIA 关联优先级（4）高于定位外壳（3）、滚动窗口（2）与语义名（1）；
 * - 若点击明确落在受保护或无法核验的悬浮外壳上，在 `strict=true` 时显式抛出 `OBSCURED_TARGET` 或
 *   `POPUP_UNVERIFIED`，绝不悄悄降级为普通导航区域。
 *
 * @param leaf 鼠标悬停、点击或 F8 命中的起始节点
 * @param blocked 屏蔽状态判断谓词
 * @param recentTriggers 最近 3 秒内鼠标经过的候选触发器列表
 * @param strict 严格模式（点选确认或切层时开启），验证失败时抛出明确错误码
 * @returns 解析成功的 `PopupSelection`；非浮层或宽松模式下未命中则返回 `undefined`
 */
export function findPopup(
  leaf: Element,
  blocked: (el: Element) => boolean,
  recentTriggers: Element[] = [],
  strict = false,
) {
  let best: PopupSelection | undefined
  let rank = 0
  let rejected: string | undefined
  for (
    let panel: Element | null = leaf, depth = 0;
    panel && depth < 20 && !panel.matches('html,body,main');
    panel = panel.parentElement, depth++
  ) {
    // 若已找到有效浮层，继续向上一旦越过其触发器说明已离开浮层边界，立即停止
    if (best && panel.contains(best.trigger)) break
    const { triggers: explicit, controlledId } = explicitTriggers(panel)
    const explicitRole = panel.matches('[popover],[role=menu],[role=listbox]')
    // 仅跳过无显式浮层声明或角色的常驻页面骨架（页头/导航/页脚/搜索栏/表单），不误伤显式声明的 <nav role="menu"> 浮层
    if (
      !explicit.length &&
      !explicitRole &&
      panel.matches('header,nav,footer,[role=banner],[role=navigation],[role=search],form')
    )
      continue
    const shape = popupShape(panel)
    const priority = explicit.length ? 4 : shape
    if (priority <= rank || panel.matches(interactive) || popoverTrigger(panel)) continue
    let trigger: Element | undefined
    let container: Element | undefined
    for (const source of explicit.length ? explicit : recentTriggers) {
      if (panel.contains(source) || source.contains(panel) || !near(panel, source)) continue
      if (!explicit.length) {
        container = relativeContainer(panel, source)
        if (!container) continue
      }
      trigger = source
      break
    }
    // 点击明确的悬浮外壳时若未能验证，不把它悄悄降级成普通导航区；
    // 但全宽吸顶栏等超尺寸页面骨架以及常规搜索表单内普通输入框不应被误判为“未核验浮层”。
    const bounds = popupBounds(panel)
    const view = panel.ownerDocument.defaultView
    const pageSizedBar =
      !!view &&
      !!bounds &&
      (bounds.width >= view.innerWidth * 0.68 || bounds.height >= view.innerHeight * 0.85)
    const inSearchForm =
      leaf.matches('input:not([type=password]):not([type=file]),textarea') &&
      !!leaf.closest('form,[role=search]')
    const declared =
      panel.matches('[popover]') ||
      (shape === 3 &&
        (explicitRole || (!pageSizedBar && !inSearchForm && popupName.test(labels(panel))))) ||
      (!!explicit.length && !!shape)
    if (!trigger && !declared) continue
    if (trigger && !explicit.length && shape === 2 && !popupName.test(labels(panel))) {
      // 仅有滚动条的普通列表不足以证明这是弹层。
      if (!trigger.hasAttribute('aria-haspopup') && !panel.matches('[role=menu],[role=listbox]'))
        continue
    }
    if (
      (declared || (shape === 3 && trigger && !inSearchForm)) &&
      (!pageSizedBar || explicitRole)
    ) {
      rank = priority
      best = undefined
      rejected =
        isExcludedPopupSurface(panel) || blocked(panel) ? 'OBSCURED_TARGET' : 'POPUP_UNVERIFIED'
    }
    if (
      !trigger ||
      explicit.length > 1 ||
      !qualifiedTrigger(panel, trigger) ||
      !qualifiedPanel(panel, blocked)
    )
      continue
    try {
      best = container
        ? localPopup(panel, trigger, container)
        : explicitPopup(panel, trigger, controlledId)
      rank = priority
      if (explicit.length) return best
    } catch {
      continue
    }
  }
  if (!best && strict && rejected) throw Error(rejected)
  return best
}

/**
 * 从当前鼠标指针所在节点识别可能的浮层触发控件：
 * 依次匹配标准触发选择器、`cursor: pointer` 推断按钮，以及无 `role` 但与定位浮层独占两子元素包装且
 * 尺寸不超过 `560×120px` 的小型悬停入口（如 `<span>记录</span>`）。
 *
 * @param node 当前指针命中的元素
 * @returns 识别到的触发控件元素；无匹配则返回 `null`
 */
export function triggerForPointer(node: Element) {
  const standard = node.closest(triggerSelector)
  if (standard) return standard
  for (let el: Element | null = node, depth = 0; el && depth < 3; el = el.parentElement, depth++) {
    if (pointerButton(el)) return el
    // 无 role 的小型悬停入口，仅认真实经过、与浮层独占同一局部包装的入口。
    const parent = el.parentElement
    if (!parent || parent.childElementCount !== 2 || parent.matches('html,body,main,nav,header'))
      continue
    const sibling = el.nextElementSibling || el.previousElementSibling
    if (!sibling || popupShape(sibling) !== 3 || el.querySelector(triggerSelector)) continue
    const box = popupBounds(el)
    if (box && box.width <= 560 && box.height <= 120 && near(sibling, el)) return el
  }
  return null
}

/**
 * 给定触发控件反向查找它当前唯一展开的悬浮面板（用于 F8 快捷键捕获与 `capture.discover` 补充展开面板）。
 * - 若触发器声明了 `aria-controls`/`aria-owns`/`popovertarget`，仅查对应 ID（最多 6 个）；
 * - 否则在与 `relativeContainer` 一致的 3 层局部父链内、按 96 节点预算搜索触发器之外的分支，
 *   要求唯一命中才返回，存在多个候选或超预算时直接放弃。
 *
 * @param trigger 触发控件元素
 * @param blocked 屏蔽状态判断谓词
 * @returns 唯一关联的已展开悬浮面板；不存在或存在歧义则返回 `undefined`
 */
export function popupForTrigger(trigger: Element, blocked: (el: Element) => boolean) {
  const root = trigger.getRootNode() as DomRoot
  const panels = new Map<Element, PopupSelection>()
  function check(node: Element) {
    if (!visible(node)) return
    const popup = findPopup(node, blocked, [trigger])
    if (popup?.trigger === trigger) panels.set(popup.panel, popup)
  }
  let declared = false
  for (const key of relations) {
    for (const id of (trigger.getAttribute(key) || '').trim().split(/\s+/).slice(0, 6)) {
      if (!id) continue
      declared = true
      const node = root.getElementById(id)
      if (node) {
        check(node)
        if (!panels.size) {
          for (
            let shell = node.parentElement, depth = 0;
            shell && !shell.matches('html,body') && depth < 6;
            shell = shell.parentElement, depth++
          ) {
            if (popupShape(shell) === 3) {
              check(shell)
              break
            }
          }
        }
      }
    }
  }
  if (declared) return panels.size === 1 ? panels.values().next().value : undefined
  // 和 relativeContainer 的三层范围一致，只遍历触发控件之外的分支。
  let budget = 96
  function scan(node: Element, depth: number) {
    if (--budget < 0 || node.contains(trigger)) return
    if (popupShape(node)) check(node)
    if (depth > 1 && !panels.has(node)) {
      for (const child of node.children) {
        if (budget < 0) break
        scan(child, depth - 1)
      }
    }
  }
  for (let el = trigger.parentElement, depth = 0; el && depth < 3; el = el.parentElement, depth++) {
    if (el.matches('html,body,main,nav,header') || el.childElementCount > 12) break
    for (const child of el.children) scan(child, 3)
    if (panels.size > 1 || budget < 0) return
    if (panels.size) return panels.values().next().value
  }
}

/**
 * 扫描当前根内所有通过显式属性声明并处于可见状态的悬浮面板（最多检查 128 个触发器、收集 24 个面板），
 * 供 `capture.discover` 纳入当前已展开的浮层区域。
 *
 * @param root 文档根或 ShadowRoot
 * @returns 可见声明式悬浮面板集合
 */
export function declaredPanels(root: DomRoot) {
  const panels = new Set<Element>()
  for (const trigger of Array.from(
    root.querySelectorAll('[aria-controls],[aria-owns],[popovertarget]'),
  ).slice(0, 128)) {
    if (!visible(trigger)) continue
    for (const key of relations) {
      for (const id of (trigger.getAttribute(key) || '').trim().split(/\s+/).slice(0, 6)) {
        const panel = id && root.getElementById(id)
        if (panel && visible(panel)) panels.add(panel)
        if (panels.size >= 24) return panels
      }
    }
  }
  return panels
}

/**
 * 根据触发控件的脱敏名称构造悬浮面板的可读显示标签（如 `「投稿」的悬浮面板`）。
 *
 * @param selection 已解析的浮层绑定对象
 * @returns 人类可读的浮层标题
 */
export function popupLabel({ trigger }: PopupSelection) {
  const label = safeText(trigger.getAttribute('aria-label') || trigger.textContent || '')
  return label ? '「' + label + '」的悬浮面板' : '悬浮面板'
}

/**
 * 为已验证的悬浮面板或面板内单个控件构造完整的 `FingerprintV1` 指纹，
 * 将 `panelCss` 作为验证区域（`region.css`），并将触发器关联描述写入 `target.popup`。
 *
 * @param selection 已验证的悬浮面板绑定对象
 * @param target 实际待定位的目标（面板外壳本身或面板内的具体控件）
 * @returns 可交由 `@re-anchor/matcher` 验证与长期订阅的指纹对象
 */
export function popupFingerprint(selection: PopupSelection, target: Element): FingerprintV1 {
  const { panel, popup, panelCss } = selection
  const css = target === panel ? panelCss : relativeSelector(target, panelCss)
  return {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    mode: 'specific',
    intent:
      target === panel ? popupLabel(selection) : safeText(target.textContent || '') || '面板内控件',
    scope: { origin: location.origin, pathPrefix: location.pathname, roots: shadowPath(panel) },
    region: { css: panelCss, cardinality: 'one' },
    target: {
      cardinality: 'one',
      css: [css],
      popup,
      must: [{ kind: 'visible', equals: true }],
      exclude: [],
      signals: [],
    },
    verify: { ready: 'regionVisible', empty: 'reject', coverage: 'target' },
  }
}
