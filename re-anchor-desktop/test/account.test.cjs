/**
 * @file 账号服务地址校验、跨账号存储隔离与 IPC API 白名单单元测试（Node `node:test`）。
 *
 * 【本文件职责】
 * 校验主进程账号与通用安全模块的核心边界：
 * 1. `serverOrigin`：放行远程 HTTPS 与本机 HTTP，拒绝远程明文、内嵌凭据、多余路径与 `file:` 协议；
 * 2. `accountScope`：仅本机默认服务旧账号 `local` 复用升级前浏览器分区，其他服务与账号严格隔离；
 * 3. `asUser` 与 `exposedPath`：未登录拒绝访问工作台，通用 `api` IPC 白名单拦截登录与测试类敏感接口。
 *
 * 【在测试链路中的上下游位置】
 * - 运行环境：Node.js 单元测试进程（`pnpm --filter @re-anchor/desktop run test`）。
 * - 被测产物：`dist/app/account.js`（源自 `src/app/account.ts`）与 `dist/shared/common.js`（源自 `src/shared/common.ts`）。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { serverOrigin, accountScope, asUser } = require('../dist/app/account')
const { exposedPath } = require('../dist/shared/common')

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
