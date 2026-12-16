import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { buildKeys, fingerprint } from './lib/dev-build.mjs'
import { controlPath, listen, request } from './lib/dev-control.mjs'
import { LocalProcesses } from './lib/processes.mjs'

test('更新匹配器只使 SDK 和捆绑 SDK 的扩展、实验室失效', () => {
  const inputs = { matcher: '1', extension: '1', testing: '1', desktop: '1' }
  const initial = buildKeys(inputs)
  function dirty(change) {
    const next = buildKeys({ ...inputs, ...change })
    return Object.keys(next).filter((key) => next[key] !== initial[key])
  }
  assert.deepEqual(dirty({}), [])
  assert.deepEqual(dirty({ matcher: '2' }), ['matcher', 'extension', 'testing'])
  assert.deepEqual(dirty({ extension: '2' }), ['extension'])
  assert.deepEqual(dirty({ desktop: '2' }), ['desktop'])
})

test('输入指纹与扫描文件顺序无关', () => {
  const files = ['dev-build', 'paths'].map(
    (name) => new URL('./lib/' + name + '.mjs', import.meta.url),
  )
  assert.equal(fingerprint([...files]), fingerprint([...files].reverse()))
  assert.notEqual(fingerprint([...files]), fingerprint(files.slice(1)))
})

test('本机开发管道区分工作区和隔离会话，异步命令失败可恢复', async (t) => {
  const key = randomUUID()
  const path = controlPath(true, key)
  assert.notEqual(path, controlPath(false, key))
  assert.notEqual(path, controlPath(true, randomUUID()))
  assert.equal(await request(path, 'status'), undefined)
  const server = await listen(path, async (message) => {
    await wait(5)
    if (message === 'status') return '就绪'
    throw Error('未识别')
  })
  t.after(() => server.close())
  await assert.rejects(request(path, 'invalid'), /未识别/)
  assert.equal(await request(path, 'status'), '就绪')
})

test('只能终止自己启动的进程，停止后不再拉起新进程', async (t) => {
  const mine = new LocalProcesses(true)
  const other = new LocalProcesses(true)
  t.after(() => {
    mine.stopAll()
    other.stopAll()
  })
  const child = other.start(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'])
  await once(child, 'spawn')
  mine.stop(child)
  mine.stopAll()
  assert.throws(() => mine.start(process.execPath, ['-v']), /已关闭/)
  assert.equal(child.exitCode, null)
  assert.equal(child.killed, false)
  const closed = once(child, 'close')
  other.stopAll()
  const [code, signal] = await closed
  assert.ok(code !== 0 || signal)
})
