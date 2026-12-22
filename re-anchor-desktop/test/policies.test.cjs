/**
 * @file 策略规则编译与截图裁切区域计算单元测试（Node `node:test`）。
 *
 * 【本文件职责】
 * 验证 `compilePolicies()` 与 `cropArea()` 的核心边界行为：
 * 1. 按完整 URL（含查询参数与 Hash）匹配所有已启用策略与目标，自动跳过停用项与损坏正则；
 * 2. 截图局部扩边被严格钳制在视口尺寸以内，完全落在视口外的目标返回 `undefined`。
 *
 * 【在测试链路中的上下游位置】
 * - 运行环境：Node.js 单元测试进程（`pnpm --filter @re-anchor/desktop run test`）。
 * - 被测产物：`dist/app/policies.js`（源自 `src/app/policies.ts`）。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { compilePolicies, cropArea } = require('../dist/app/policies')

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

test('无元素的整页规则独立生效，停用后恢复，不下发给元素匹配器', () => {
  const state = {
    policies: [{ id: 'p', enabled: true }],
    rules: [
      {
        id: 'r',
        policyId: 'p',
        name: '财务设置',
        pattern: '^https://shop[.]test/billing',
        blockPage: true,
      },
    ],
    targets: [{ ruleId: 'r', enabled: true }],
  }
  const check = compilePolicies(state)
  assert.deepEqual(check.pageRules, state.rules)
  assert.deepEqual(check('https://shop.test/billing'), [])
  state.targets = []
  assert.equal(compilePolicies(state).pageRules.length, 1)
  state.policies[0].enabled = false
  assert.deepEqual(compilePolicies(state).pageRules, [])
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
