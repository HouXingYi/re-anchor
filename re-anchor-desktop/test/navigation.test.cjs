const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { setImmediate: nextTurn } = require('node:timers/promises')
const { installNavigation } = require('../dist/navigation')

function browser() {
  const contents = new EventEmitter()
  const visits = []
  const policy = { active: true, followed() {}, blocked() {}, canFollow: () => policy.active }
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
