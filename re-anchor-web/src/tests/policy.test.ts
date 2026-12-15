import { describe, expect, it } from 'vitest'
import {
  activeTargets,
  captureConflict,
  exactPattern,
  health,
  suggestDestination,
  testPattern,
} from '../shared/rules'
import { emptyListing, type Target } from '../contracts'

const url = 'https://shop.example.com:441/orders?page=12#tab?filter=back'
const old = 'https://shop.example.com:441/orders?page=12#tab'
const makeTarget = (id: string, ruleId: string): Target => ({
  id,
  ruleId,
  name: '导出',
  url,
  mask: 'blur',
  appearance: { kind: 'page' },
  fingerprint: {},
  revision: 1,
  enabled: true,
  hits: 0,
  visits: 0,
})
const data = {
  ...emptyListing(),
  policies: [
    { id: 'a', name: 'A', enabled: false, envId: 'default' },
    { id: 'b', name: 'B', enabled: true, envId: 'default' },
  ],
  rules: [
    { id: 'aa', name: 'A1', policyId: 'a', pattern: exactPattern(old) },
    { id: 'ab', name: 'A2', policyId: 'a', pattern: exactPattern(url) },
    { id: 'bb', name: 'B1', policyId: 'b', pattern: exactPattern(url) },
  ],
  targets: [
    makeTarget('1', 'ab'),
    makeTarget('2', 'bb'),
    { ...makeTarget('3', 'bb'), enabled: false },
  ],
}
describe('网址与策略', () => {
  it('完整匹配包含端口、参数和 Hash 路由', () => {
    expect(testPattern(exactPattern(url), url).matches).toBe(true)
    expect(testPattern(exactPattern(url), old).matches).toBe(false)
    expect(testPattern(exactPattern(url), url.replace(':441', '')).matches).toBe(false)
  })
  it('精确规则保留正则特殊字符的字面含义', () => {
    const value = 'https://e.test/item?a.b=(+)*[name]{1,2}$#a|b'
    expect(testPattern(exactPattern(value), value).matches).toBe(true)
    expect(testPattern(exactPattern(value), value.replace('a.b', 'adb')).matches).toBe(false)
  })
  it('拒绝畸形、过长和空表达式', () => {
    for (const pattern of ['[', '*', 'a'.repeat(4097), ' '])
      expect(testPattern(pattern, url).error).toBeTruthy()
  })
  it('关联入口保留用户指定的规则，即使不匹配也不擅自改选其它规则', () => {
    expect(suggestDestination(data, url, { ruleId: 'aa' })).toEqual({ policyId: 'a', ruleId: 'aa' })
  })
  it('自由采集及只指定策略时不限制页面，在新网址上允许新建规则', () => {
    expect(captureConflict(data, 'https://example.org', {})).toBeUndefined()
    expect(captureConflict(data, 'https://example.org', { policyId: 'b' })).toBeUndefined()
  })
  it('从指定规则发起时，在点选前提示网址不符，可打开该规则下已采集的网址', () => {
    const where = { policyId: 'a', ruleId: 'ab' }
    expect(captureConflict(data, old, where)?.original).toBe(url)
    expect(captureConflict(data, old, where)?.message).toContain('A2')
    expect(captureConflict(data, url, where)).toBeUndefined()
  })
  it('重新采集只返回原目标的网址，规则变更后不提供不再适用的链接', () => {
    const where = { policyId: 'a', replace: data.targets[0] }
    expect(captureConflict(data, old, where)?.original).toBe(url)
    expect(captureConflict(data, url, where)).toBeUndefined()
    const changed = {
      ...data,
      rules: data.rules.map((r) => ({ ...r, pattern: exactPattern(old) })),
    }
    const conflict = captureConflict(changed, url, where)
    expect(conflict?.message).toContain('不符合')
    expect(conflict?.original).toBeUndefined()
  })
  it('规则或目标已删除时不悄悄改成新建', () => {
    const where = { policyId: 'a', replace: data.targets[0] }
    for (const removed of [{ policies: [] }, { rules: [] }, { targets: [] }])
      expect(captureConflict({ ...data, ...removed }, url, where)?.message).toContain('删除')
  })
  it('策略入口只推荐本策略下的匹配规则', () => {
    expect(suggestDestination(data, url, { policyId: 'b' })).toEqual({
      policyId: 'b',
      ruleId: 'bb',
    })
  })
  it('匹配规则能推荐停用的策略供继续采集，执行时只显示两级启用的目标', () => {
    expect(suggestDestination(data, url, {})).toEqual({ policyId: 'a', ruleId: 'ab' })
    expect(activeTargets(data, url).map((t) => t.id)).toEqual(['2'])
    expect(activeTargets(data, old)).toEqual([])
  })
  it('区分未统计、没有样本和零命中', () => {
    const target = data.targets[0]
    expect(health({ ...target, appearance: { kind: 'none' } })).toBe('不统计')
    expect(health(target)).toBe('暂无数据')
    expect(health({ ...target, health: 0 })).toBe('0%')
  })
})
