const test = require('node:test')
const assert = require('node:assert/strict')
const { compilePolicies, cropArea } = require('../dist/policies')
test('按完整 URL 匹配所有启用规则，不丢查询参数或 Hash', () => {
  const state = {
    policies: [
      { id: '1', enabled: true },
      { id: '2', enabled: false },
    ],
    rules: ['^https://test[.]local/path[?]p=1#hash$', 'test[.]local', '.*', '[', '.*'].map(
      (pattern, i) => ({ policyId: i === 2 ? '2' : '1', id: i, pattern }),
    ),
    targets: [0, 1, 2, 3, 4].map((ruleId) => ({ ruleId, enabled: ruleId !== 4 })),
  }
  const matches = compilePolicies(state)
  assert.deepEqual(
    matches('https://test.local/path?p=1#hash').map((t) => t.ruleId),
    [0, 1],
  )
  assert.deepEqual(
    matches('https://test.local/path?p=1').map((t) => t.ruleId),
    [1],
  )
})
test('截图扩边限制在视口内', () => {
  const size = { width: 600, height: 500 }
  assert.deepEqual(cropArea({ x: -2, y: 450, width: 200, height: 70 }, size, 1), {
    x: 0,
    y: 402,
    width: 248,
    height: 98,
  })
  assert.equal(cropArea({ x: 700, y: 60, width: 40, height: 60 }, size, 1), undefined)
})
