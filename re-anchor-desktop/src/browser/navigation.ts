/**
 * @file 浏览视图导航守卫与新标签链接拦截模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 为内置浏览视图的 `WebContents` 安装统一导航与弹窗安全策略：
 * 1. 对 `will-navigate` 和 `will-redirect` 强制执行 HTTP(S) 白名单校验，拦截 `file:`、`javascript:`、`mailto:` 或含账号密码的危险地址。
 * 2. 始终拒绝页面自行新建系统浏览器窗口（`{ action: 'deny' }`）；仅在确认是 500ms 内真实本机用户点击/回车触发的
 *    前台普通链接（非弹窗、非 POST 表单、非后台标签）时，交给宿主打开标签页并保留原 `httpReferrer`。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（拦截来自客体网页渲染进程的导航请求）。
 * - 上游调用方：`browser/browser.ts` 在构造 `Page` 时对客体 `WebContents` 调用 `installNavigation()`。
 * - 下游依赖：`shared/common.ts`（`address()` 地址校验）。
 */
import type { HandlerDetails, WebContents } from 'electron'
import { address } from '../shared/common'

/** 本机鼠标抬起或键盘激活后允许消耗一次新标签跳转的有效时间窗（毫秒）。 */
const activationLifetimeMs = 500

/** 经过校验可安全跟随的前台链接描述。 */
export type Link = Pick<HandlerDetails, 'url' | 'referrer'>

/** 由宿主页面提供的实时策略回调，决定当前是否允许自动跟随链接跳转。 */
interface NavigationPolicy {
  /** 返回 `true` 表示页面处于正常可见浏览状态（例如未处于元素点选模式）。 */
  canFollow: () => boolean
  /** 工作台宿主提供标签页打开能力；独立页面仍可沿用当前视图打开。 */
  openTab?: (link: Link) => Promise<void>
}

/**
 * 过滤并提取允许在当前视图中跟随打开的前台普通链接。
 * 拒绝带 `postBody` 的表单提交、非 `foreground-tab` 处置（如弹窗/后台标签）、含窗口特性参数以及不合法协议的 URL。
 * @param details Electron `setWindowOpenHandler` 提供的打开窗口详情。
 * @returns 校验通过的 `{ url, referrer }`；不符合条件则返回 `undefined`。
 */
function foregroundLink(details: HandlerDetails): Link | undefined {
  if (details.postBody || details.disposition !== 'foreground-tab') return
  // 仅指定目标 frame 名称并不意味着它是弹窗；Chromium 会先解析已有 frame，真正的独立窗口会通过 disposition 上报。
  // features 中除 noopener / noreferrer 之外若出现 width/height/popup 等特性，则视为弹窗一律拒绝。
  if (details.features.split(',').some((item) => !/^(?:noopener|noreferrer)?$/i.test(item.trim())))
    return
  try {
    return { url: address(details.url), referrer: details.referrer }
  } catch {
    return
  }
}

/**
 * 为客体网页 `WebContents` 挂载导航地址白名单校验与单次用户激活的新标签跟随机制。
 * @param contents 原生浏览视图的 `WebContents`。
 * @param policy 动态控制是否允许跟随链接的策略对象。
 */
export function installNavigation(contents: WebContents, policy: NavigationPolicy) {
  // 记录本机有效用户交互的过期时间戳（基于 performance.now()），每次新窗口请求只能消费一次。
  let nativeUntil = 0

  /** 立即清空本机交互激活标记，防止后续脚本借用同一次点击。 */
  function clearActivation() {
    nativeUntil = 0
  }

  /** 在允许跟随状态下开启短暂的本机激活时间窗。 */
  function arm() {
    nativeUntil = policy.canFollow() ? performance.now() + activationLifetimeMs : 0
  }

  // 阻断页面主框架跳转或服务端重定向至非 HTTP(S) / 含凭据的非法 URL。
  const guard = (event: Electron.Event<{ url: string }>) => {
    try {
      address(event.url)
    } catch {
      event.preventDefault()
    }
  }
  contents.on('will-navigate', guard)
  contents.on('will-redirect', guard)
  contents.on('blur', clearActivation)
  // 仅顶层主框架开始导航时失效激活态，子 iframe 加载不清除顶层交互。
  contents.on('did-start-navigation', ({ isMainFrame }) => {
    if (isMainFrame) clearActivation()
  })
  contents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') clearActivation()
    if (mouse.type === 'mouseUp' && mouse.button === 'left') arm()
  })
  contents.on('before-input-event', (_event, input) => {
    const enter = input.type === 'keyDown' && input.key === 'Enter'
    const space = input.type === 'keyUp' && input.key === ' '
    if (!input.isAutoRepeat && (enter || space)) arm()
  })

  /**
   * 校验并消费单次本机激活凭证，在下一事件循环中由宿主打开目标链接。
   * @param link 经 `foregroundLink` 筛选出的目标链接；若为 `undefined` 也会立即消费掉本次激活防止后续重用。
   */
  function handleRequest(link: Link | undefined) {
    const native = performance.now() < nativeUntil
    clearActivation()
    if (!native || !link || !policy.canFollow()) return
    const source = contents.getURL()
    // 延迟至 setImmediate 执行，避免在同步的 window-open 钩子内重入导航，并在执行前二次确认页面状态未变。
    setImmediate(() => {
      if (contents.isDestroyed() || !policy.canFollow() || contents.getURL() !== source) return

      void follow(link).catch(() => {
        // 加载失败时由 Chromium 原生展示错误页，或可能已被更新的导航覆盖。
      })
    })
  }

  /** 在当前视图内打开链接并透传原页面 Referrer 策略。 */
  function follow(link: Link) {
    if (policy.openTab) return policy.openTab(link)
    return contents.loadURL(link.url, { httpReferrer: link.referrer })
  }

  contents.setWindowOpenHandler((details) => {
    handleRequest(foregroundLink(details))
    return { action: 'deny' }
  })
}
