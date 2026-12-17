const test = require('node:test')
const assert = require('node:assert/strict')
const { serverOrigin, accountScope, asUser } = require('../dist/account')
const { exposedPath } = require('../dist/common')

test('业务地址允许本机 HTTP 和远程 HTTPS，拒绝凭据、路径和远程明文服务', () => {
  assert.equal(serverOrigin('https://Anchor.example:9443/'), 'https://anchor.example:9443')
  assert.equal(serverOrigin('http://127.0.0.1:18080'), 'http://127.0.0.1:18080')
  for (const bad of [
    'http://anchor.example',
    'https://u@anchor.example',
    'https://a/b',
    'file:///',
  ]) {
    assert.throws(() => serverOrigin(bad))
  }
})

test('只有原本机服务的旧账号复用升级前的浏览器存储', () => {
  const local = 'http://127.0.0.1:18080'
  const central = 'https://anchor.example'
  assert.equal(accountScope(local, 'local'), '')
  assert.notEqual(accountScope(central, 'local'), '')
  assert.notEqual(accountScope(central, 'a'), accountScope(central, 'b'))
  assert.notEqual(accountScope(central, 'a'), accountScope(local, 'a'))
})

test('未登录不能访问工作台，普通 IPC 不能读取登录凭据', () => {
  assert.throws(() => asUser(() => 1), /登录/)
  for (const path of [
    '/login',
    '/logout',
    '/me',
    '/environments',
    '/observations',
    '/reports',
    '/cases',
  ]) {
    assert.throws(() => exposedPath(path, 'POST'))
  }
})
