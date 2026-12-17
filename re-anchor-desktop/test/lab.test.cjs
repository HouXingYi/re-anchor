const { test } = require('node:test')
const assert = require('node:assert/strict')
const { compareCase } = require('../dist/test-fixtures')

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
