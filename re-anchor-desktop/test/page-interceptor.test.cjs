const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { attachPageInterceptor } = require('../dist/browser/page-interceptor')

test('原生接口优先，原生规则加载失败时不切换到兼容实现', () => {
  const wc = new EventEmitter()
  Object.defineProperty(wc, 'session', { get: () => assert.fail('原生路径不应访问 Session') })
  wc.setPageAccessRules = (patterns) => patterns.length === 0
  wc.matchPageAccessRule = () => 3
  const blocked = []
  const interceptor = attachPageInterceptor(wc, (url) => blocked.push(url))
  assert.equal(interceptor.replace(['/secret']), false)
  assert.equal(interceptor.match('https://example.org/'), 3)
  wc.emit('page-access-blocked', { url: 'https://example.org/secret' })
  assert.deepEqual(blocked, ['https://example.org/secret'])
  assert.equal(interceptor.replace([]), true)
})

function browserSession() {
  let before, headers
  return {
    webRequest: {
      onBeforeRequest: (filter, handler) => {
        before = handler ?? filter
      },
      onHeadersReceived: (filter, handler) => {
        headers = handler ?? filter
      },
    },
    request(id, url, response = false) {
      let cancelled
      const handle = response ? headers : before
      handle({ webContentsId: id, url, resourceType: 'mainFrame' }, ({ cancel }) => {
        cancelled = cancel
      })
      return cancelled
    },
    detached: () => before === null && headers === null,
  }
}

function tab(session, id) {
  const wc = Object.assign(new EventEmitter(), { session, id, stop() {} })
  const blocked = []
  const interceptor = attachPageInterceptor(wc, (url, index) => blocked.push({ url, index }))
  return { interceptor, blocked, close: () => wc.emit('destroyed') }
}

test('兼容层按标签和环境隔离规则，关闭一个标签后其他标签仍拦截，最后一个关闭时释放监听器', () => {
  const session = browserSession()
  const other = browserSession()
  const one = tab(session, 1)
  const two = tab(session, 2)
  const three = tab(other, 1)
  const url = 'https://example.org/orders/42'
  one.interceptor.replace(['/not-this', '/orders/', '/42$'])
  two.interceptor.replace(['/other'])
  assert.equal(session.request(1, url), true)
  assert.deepEqual(one.blocked, [{ url, index: 1 }])
  assert.equal(session.request(2, url), false)
  assert.equal(session.request(99, url), false)
  assert.equal(other.request(1, url), false)
  one.close()
  assert.equal(session.request(1, url), false)
  two.interceptor.replace(['/orders/'])
  assert.equal(session.request(2, url, true), true)
  two.close()
  assert.ok(session.detached())
  assert.ok(!other.detached())
  three.close()
})

test('兼容层使用 RE2 语法，非法规则使整份快照拒绝访问，重新下发后恢复', () => {
  const session = browserSession()
  const { interceptor, close } = tab(session, 7)
  const url = 'https://example.org/allowed'
  for (const invalid of ['', '[', '(?=only-js)']) {
    assert.equal(interceptor.replace(['/secret', invalid]), false)
    assert.equal(session.request(7, url), true)
    assert.equal(interceptor.replace([]), true)
    assert.equal(session.request(7, url), false)
  }
  close()
})
