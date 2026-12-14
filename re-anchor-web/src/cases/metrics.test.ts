import { describe, expect, it } from 'vitest'

import { compare, summarize } from './metrics'

describe('对象级报告', () => {
  it('识别同数错配，对重复命中计误选', () => {
    const expected = ['a', 'b', 'c']
    expect(compare(expected, ['a', 'a', 'address'])).toEqual({
      correct: ['a'],
      extra: ['a', 'address'],
      missing: ['b', 'c'],
      exact: false,
    })
    expect(compare(expected, ['a', 'c', 'b'])?.exact).toBe(true)
    expect(compare([], [])?.exact).toBe(true)
    expect(compare([], null)).toBeNull()
  })
  it('区分集合相同和断言通过，不适用不计通过', () => {
    expect(
      summarize([
        { id: 'a', expected: [], actual: [], passed: false, durationMs: 3 },
        { id: 'b', expected: [], actual: null, passed: false, durationMs: 0 },
        { id: 'c', expected: ['a'], actual: ['b'], durationMs: 2 },
        { id: 'd', expected: ['a'], actual: ['a'], durationMs: 4 },
      ]),
    ).toEqual({ accurate: 2, tested: 3, extra: 1, missing: 1, passed: 1, duration: 9 })
  })
})
