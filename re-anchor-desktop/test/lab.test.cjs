/**
 * @file 回归评测多重集比对逻辑单元测试（Node `node:test`）。
 *
 * 【本文件职责】
 * 验证 `compareCase()` 按多重集计算多选与漏选，确保：
 * 1. 命中总数相同但存在重复命中与漏选时准确判为 `FAILED`；
 * 2. 无期望值的现场判为 `UNVERIFIED`，预期为空的删除用例在 `mismatch` 时判为 `PASSED`，非删除用例判为 `FAILED`。
 *
 * 【在测试链路中的上下游位置】
 * - 运行环境：Node.js 单元测试进程（`pnpm --filter @re-anchor/desktop run test`）。
 * - 被测产物：`dist/testing/test-fixtures.js`（源自 `src/testing/test-fixtures.ts`）。
 */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { compareCase } = require('../dist/testing/test-fixtures')

test('相同命中数不能掩盖重复和漏选', () => {
  const result = compareCase({ actual: ['A', 'A'], decision: 'matched' }, ['A', 'B'], false)
  assert.deepEqual(result.extra, ['A'])
  assert.deepEqual(result.missing, ['B'])
  assert.equal(result.status, 'FAILED')
})

test('没有预期的现场与预期为空的删除用例分别判定', () => {
  const none = { actual: [], decision: 'mismatch' }
  assert.equal(compareCase(none, undefined, false).status, 'UNVERIFIED')
  assert.equal(compareCase(none, [], true).status, 'PASSED')
  assert.equal(compareCase(none, [], false).status, 'FAILED')
})
