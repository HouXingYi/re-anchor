const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Replay } = require('../dist/replay')
const { address, exposedPath, until } = require('../dist/common')
test('UI 只能使用允许的业务路由，不能写入执行权或通过 IPC 触发动作', () => {
  for (const url of ['file:///x', 'javascript:alert(1)', 'data:,a', 'https://s:p@website.example/'])
    assert.throws(() => address(url))
  for (const path of [
    '/runs',
    '/runs/9/steps/1/events',
    '/control/session',
    '/repairs/9/validations',
    '//outside.invalid',
    '/cases/../../runs',
    '/tasks/%2e%2e/runs',
  ])
    assert.throws(() => exposedPath(path, 'POST'))
  assert.equal(exposedPath('/tasks?envId=abc', 'GET'), '/tasks?envId=abc')
})
function setup({ allow = true, ambiguous = false, fail = false } = {}) {
  const commands = [],
    events = [],
    progress = []
  const page = {
    navigate: async () => {},
    command: async (method) => {
      commands.push(method)
      if (method === 'replay.locate')
        return ambiguous
          ? { decision: 'uncertain', count: 2 }
          : { decision: 'matched', count: 1, token: 'only-once' }
      if (method === 'replay.perform') {
        if (fail) throw Error('NETWORK')
        return { performed: true }
      }
      if (method === 'replay.check') return { passed: true }
      if (method === 'matcher.preview') return { decision: 'matched', count: 3 }
    },
  }
  const request = async (path, method, body) => {
    if (path === '/control/session') return {}
    if (path === '/runs')
      return {
        taskId: 'task',
        runId: 'run',
        envId: 'env',
        steps: [{ action: 'click', intent: '查看', after: [{ kind: 'visible' }] }],
      }
    if (path.endsWith('/events')) {
      events.push(body.event)
      return { dispatchAllowed: allow }
    }
    if (path.endsWith('/transitions')) return body
    throw Error('unexpected ' + path)
  }
  const controller = new Replay(
    async () => page,
    (_, p) => progress.push(p),
    request,
  )
  async function run() {
    await assert.rejects(controller.start({ taskId: 'task', grantId: 'g' }))
    controller.set('replay')
    await controller.start({ taskId: 'task', grantId: 'g' })
    assert.throws(() => controller.set('browse'))
    await until(() => (controller.busy ? undefined : true))
    return progress.at(-1)
  }
  return { commands, events, run }
}
test('登记授权、动作、核验顺序唯一，最终目标只预览', async () => {
  const t = setup()
  assert.equal((await t.run()).status, 'SUCCEEDED')
  assert.deepEqual(t.events, ['DISPATCH_INTENT', 'SENT', 'VERIFIED'])
  assert.deepEqual(t.commands, [
    'replay.locate',
    'replay.perform',
    'replay.check',
    'matcher.preview',
  ])
})
test('丢失回执后进入人工核对，动作没有重试', async () => {
  const t = setup({ fail: true })
  assert.equal((await t.run()).status, 'OUTCOME_UNKNOWN')
  assert.deepEqual(t.events, ['DISPATCH_INTENT'])
  assert.deepEqual(t.commands, ['replay.locate', 'replay.perform'])
})
for (const [title, input] of [
  ['定位歧义', { ambiguous: true }],
  ['授权被收回', { allow: false }],
]) {
  test(title + '时不执行动作', async () => {
    const t = setup(input)
    assert.equal((await t.run()).status, 'FAILED')
    assert.deepEqual(t.commands, ['replay.locate'])
  })
}
