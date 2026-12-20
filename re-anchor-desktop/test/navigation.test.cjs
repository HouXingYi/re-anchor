/**
 * @file 内置浏览视图导航守卫与新窗口拦截单元测试（Node `node:test`）。
 *
 * 【本文件职责】
 * 使用轻量 `EventEmitter` 模拟 Electron `WebContents`，全面覆盖 `installNavigation()` 的安全不变量：
 * 1. 新窗口请求一律拒绝另建系统窗口，且仅消耗一次真实本机点击/回车激活并在当前视图保留原 `httpReferrer` 打开；
 * 2. 拒绝非 HTTP(S) 协议、含凭据 URL、弹窗 features、POST 表单及后台标签，拒绝后立即作废同次点击防止复用；
 * 3. 点选模式、失焦、主框架跳转后禁止借用先前点击；子框架加载不清除顶层键盘/鼠标激活；
 * 4. `will-navigate` 与 `will-redirect` 均执行同等协议白名单拦截；具名前台标签允许在当前会话安全打开。
 *
 * 【在测试链路中的上下游位置】
 * - 运行环境：Node.js 单元测试进程（`pnpm --filter @re-anchor/desktop run test`）。
 * - 被测产物：`dist/browser/navigation.js`（源自 `src/browser/navigation.ts`）。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { setImmediate: nextTurn } = require('node:timers/promises')
const { installNavigation } = require('../dist/browser/navigation')

/**
 * 构造安装了导航守卫的模拟 `WebContents` 测试夹具，便于同步触发鼠标/键盘与 `setWindowOpenHandler`。
 * @returns 包含模拟 `contents`、记录跳转轨迹的 `visits` 以及 `click`/`open` 快捷触发器的对象。
 */
function browser(openTab) {
  const contents = new EventEmitter()
  const visits = []
  const policy = { active: true, openTab, canFollow: () => policy.active }
  const target = 'https://example.test/videos/1'
  const referrer = { url: 'https://example.test/', policy: 'strict-origin-when-cross-origin' }
  contents.getURL = () => referrer.url
  contents.isDestroyed = () => false
  contents.setWindowOpenHandler = (handler) => {
    contents.open = handler
  }
  contents.loadURL = async (url, options) => visits.push({ url, options })
  installNavigation(contents, policy)
  const open = (overrides = {}) => {
    const result = contents.open({
      url: target,
      frameName: '',
      features: '',
      disposition: 'foreground-tab',
      referrer,
      ...overrides,
    })
    assert.deepEqual(result, { action: 'deny' }, '不允许另建系统窗口')
  }
  const click = () => {
    for (const type of ['mouseDown', 'mouseUp'])
      contents.emit('before-mouse-event', {}, { type, button: 'left' })
  }
  return { contents, visits, target, referrer, policy, open, click }
}

test('新窗口请求只消耗一次本机输入，保留原站点的引用策略', async () => {
  const { visits, referrer, target, click, open } = browser()
  open()
  click()
  open({ features: 'noopener,noreferrer', frameName: '_blank' })
  open({ url: 'https://example.test/unwanted' })
  await nextTurn()
  assert.deepEqual(visits, [{ url: target, options: { httpReferrer: referrer } }])
})

test('工作台有标签页宿主时，真实点击打开新标签并保留原网页', async () => {
  const tabs = []
  const { visits, referrer, target, click, open } = browser(async (link) => tabs.push(link))
  open()
  click()
  open({ frameName: '_blank' })
  open({ url: 'https://example.test/unwanted' })
  click()
  open({ disposition: 'new-window' })
  await nextTurn()
  assert.deepEqual(tabs, [{ url: target, referrer }])
  assert.deepEqual(visits, [])
})

test('阻止非网页地址、凭据、弹窗、表单和后台页，拒绝后不能重用同次点击', async () => {
  const { visits, click, open } = browser()
  for (const request of [
    { url: 'file:///order.pdf' },
    { url: 'javascript:void(0)' },
    { url: 'data:text/html,unsafe' },
    { url: 'https://name:password@example.test/' },
    { url: 'about:blank' },
    { url: 'blob:https://example.test/xyz' },
    { features: 'popup' },
    { features: 'width=600,height=400' },
    { postBody: { data: [] } },
    { disposition: 'new-window' },
    { disposition: 'background-tab' },
  ]) {
    click()
    open(request)
    open()
  }
  await nextTurn()
  assert.deepEqual(visits, [])
})

test('点选和切换后的页面不能借用之前的点击', async () => {
  const { contents, policy, visits, click, open } = browser()
  policy.active = false
  click()
  policy.active = true
  open()
  click()
  contents.emit('blur')
  open()
  click()
  contents.emit('did-start-navigation', { isMainFrame: true })
  open()
  click()
  open()
  policy.active = false
  await nextTurn()
  assert.deepEqual(visits, [])
})

test('子框架加载不清除顶层操作，键盘 Enter 也可激活链接', async () => {
  const { contents, visits, open } = browser()
  contents.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter' })
  contents.emit('did-start-navigation', { isMainFrame: false })
  open()
  await nextTurn()
  assert.equal(visits.length, 1)
})

test('页面自身的导航与服务端重定向仍执行相同地址校验', () => {
  const { contents } = browser()
  for (const event of ['will-navigate', 'will-redirect']) {
    const blocked = []
    for (const url of ['https://example.test/', 'file:///tmp/test', 'mailto:user@example.test']) {
      contents.emit(event, { url, preventDefault: () => blocked.push(url) })
    }
    assert.deepEqual(blocked, ['file:///tmp/test', 'mailto:user@example.test'])
  }
})

test('具名前台标签在当前会话打开', async () => {
  const { click, open, visits, target } = browser()
  click()
  open({ frameName: '_black', url: target + '?v=1#episode' })
  await nextTurn()
  assert.equal(visits[0].url, target + '?v=1#episode')
})
