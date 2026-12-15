const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { TraceLog, traces, decodeTrace } = require('../dist/ai-traces')
const { api } = require('../dist/common')

const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url')
const metadata = {
  mode: 'external',
  provider: 'kimi',
  model: 'kimi-k3.1-pro',
  attempted: true,
  httpStatus: 200,
  requestId: 'msh-123',
  completionId: 'chatcmpl-456',
  inputTokens: 439,
  outputTokens: 52,
  elapsedMs: 82,
  content: JSON.stringify({
    status: 'update',
    pattern: '^https://www(?!xxx)question我误入了无意义字符串，需重写',
  }),
}
test('仅保留调用回执字段，拒绝畸形头或隐私字段', () => {
  for (const h of [null, 'bad??', encode({ model: 'a' }), 'a'.repeat(5121)])
    assert.equal(decodeTrace(h), undefined)
  const row = decodeTrace(
    encode({ ...metadata, snapshot: 'should-not-leak', apiKey: 'fake-secret' }),
  )
  assert.equal(row.requestId, 'msh-123')
  assert.equal(row.inputTokens, 439)
  assert.ok(
    !JSON.stringify(row).includes('fake-secret') &&
      !JSON.stringify(row).includes('should-not-leak'),
  )
})
test('请求、外部回执和本地拒绝保持同一编号，服务失败仍可核对', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ra-traces-'))
  const original = global.fetch
  t.after(async () => {
    global.fetch = original
    await rm(dir, { recursive: true, force: true })
  })
  await traces.open(dir)
  let requestId
  global.fetch = async (_url, params) => {
    requestId = params.headers['X-Request-Id']
    return Response.json({ status: 'update' }, { headers: { 'x-ra-trace': encode(metadata) } })
  }
  const result = await api('/analyze', 'POST', { operation: 'configure', snapshot: 'do-not-store' })
  assert.equal(result.traceId, requestId)
  await traces.review(result.traceId, 'rejected', '生成的网址未匹配当前页面。')
  global.fetch = async () =>
    Response.json(
      { message: '上游错误' },
      {
        status: 503,
        headers: {
          'x-ra-trace': encode({
            ...metadata,
            httpStatus: 429,
            content: undefined,
            errorCode: 'PROVIDER_HTTP',
          }),
        },
      },
    )
  await assert.rejects(() => api('/analyze', 'POST', { operation: 'repair' }), /上游错误/)
  global.fetch = async () => {
    throw Error('secret-exception-body')
  }
  await assert.rejects(() => api('/analyze', 'POST', { operation: 'test' }))
  const disk = await readFile(join(dir, 'ai-calls.json'), 'utf8')
  assert.doesNotMatch(disk, /do-not-store|secret-exception-body/)
  const restored = new TraceLog()
  await restored.open(dir)
  const [transport, problem, first] = restored.list().records
  assert.equal(transport.status, 'failed')
  assert.equal(transport.modelCall, undefined)
  assert.equal(problem.modelCall.httpStatus, 429)
  assert.equal(problem.status, 'failed')
  assert.equal(first.id, requestId)
  assert.equal(first.review.verdict, 'rejected')
  assert.equal(first.modelCall.content, metadata.content)
  assert.equal(first.modelCall.outputTokens, 52)
  assert.equal(first.modelCall.completionId, 'chatcmpl-456')
  await restored.clear()
  const empty = new TraceLog()
  await empty.open(dir)
  assert.equal(empty.list().records.length, 0)
})
test('调用记录按开始时间保留最近100项，乱序完成不会串写，清空后迟到回答不会回填', async () => {
  const store = new TraceLog()
  const entries = Array.from({ length: 104 }, () => store.begin('configure'))
  for (const [i, entry] of entries.toReversed().entries())
    await store.finish(entry, { ...metadata, requestId: 'request-' + i })
  const records = store.list().records
  assert.equal(records.length, 100)
  assert.equal(records[0].modelCall.requestId, 'request-0')
  assert.equal(records[99].modelCall.requestId, 'request-99')
  const late = store.begin('repair')
  await store.clear()
  await store.finish(late, metadata)
  assert.deepEqual(store.list().records, [])
})
