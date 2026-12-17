const { test } = require('node:test')
const assert = require('node:assert/strict')
const { beginAnalysis, decodeReceipt, logAnalysis } = require('../dist/analysis-diagnostics')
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
    assert.equal(decodeReceipt(h), undefined)
  const row = decodeReceipt(
    encode({ ...metadata, snapshot: 'should-not-leak', apiKey: 'fake-secret' }),
  )
  assert.equal(row.provider, 'kimi')
  assert.equal(row.httpStatus, 200)
  for (const key of [
    'model',
    'requestId',
    'completionId',
    'content',
    'inputTokens',
    'snapshot',
    'apiKey',
  ])
    assert.equal(row[key], undefined)
  assert.ok(
    !JSON.stringify(row).includes('fake-secret') &&
      !JSON.stringify(row).includes('should-not-leak'),
  )
})
test('相同的本地 503 按真实上游回执解释，不回显错误正文', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  for (const [receipt, hint] of [
    [{ errorCode: 'PROVIDER_NETWORK' }, /Kimi.*网络/],
    [
      { errorCode: 'PROVIDER_NETWORK', networkError: 'connect_timeout', connectionRetries: 1 },
      /Kimi.*超时.*重连/,
    ],
    [{ errorCode: 'PROVIDER_NETWORK', networkError: 'read_timeout' }, /Kimi.*响应超时/],
    [{ errorCode: 'PROVIDER_HTTP', httpStatus: 400 }, /Kimi.*400/],
    [{ errorCode: 'PROVIDER_HTTP', httpStatus: 401 }, /Kimi.*密钥/],
    [{ errorCode: 'PROVIDER_OUTPUT', httpStatus: 200 }, /Kimi.*格式/],
    [undefined, /AI 分析服务/],
  ]) {
    global.fetch = async () =>
      Response.json(
        { code: 'AI_UNAVAILABLE', message: '分析服务不可用' },
        {
          status: 503,
          headers: receipt
            ? {
                'x-ra-trace': encode({
                  provider: 'kimi',
                  mode: 'external',
                  attempted: true,
                  ...receipt,
                }),
              }
            : {},
        },
      )
    const call = beginAnalysis()
    await assert.rejects(api('/analyze', 'POST', { operation: 'configure' }, call), hint)
    assert.match(call.failure, hint)
  }
  const call = decodeReceipt(
    encode({ ...metadata, networkError: 'raw-credentials', connectionRetries: 300 }),
  )
  assert.equal(call.networkError, undefined)
  assert.equal(call.connectionRetries, undefined)
})

test('开发诊断默认关闭，开启后按同一编号记录结果且不保留页面或模型内容', async (t) => {
  const { fetch } = global
  const previous = process.env.RA_AI_DIAGNOSTICS
  const write = console.info
  const records = []
  console.info = (_name, record) => records.push(record)
  t.after(() => {
    global.fetch = fetch
    console.info = write
    if (previous === undefined) delete process.env.RA_AI_DIAGNOSTICS
    else process.env.RA_AI_DIAGNOSTICS = previous
  })
  delete process.env.RA_AI_DIAGNOSTICS
  logAnalysis('disabled', { phase: 'draft', outcome: 'rejected' })
  assert.deepEqual(records, [])

  process.env.RA_AI_DIAGNOSTICS = '1'
  let requestId
  global.fetch = async (_url, params) => {
    requestId = params.headers['X-Request-Id']
    return Response.json(
      { status: 'update', reason: 'private-answer' },
      {
        headers: { 'x-ra-trace': encode(metadata) },
      },
    )
  }
  const result = await api('/analyze', 'POST', { operation: 'configure', snapshot: 'private-page' })
  assert.equal(result.traceId, requestId)
  logAnalysis(result.traceId, { phase: 'draft', outcome: 'rejected' })
  assert.deepEqual(
    records.map(({ id, phase }) => [id, phase]),
    [
      [requestId, 'response'],
      [requestId, 'draft'],
    ],
  )
  assert.doesNotMatch(JSON.stringify(records), /private-answer|private-page|msh-123/)
})
