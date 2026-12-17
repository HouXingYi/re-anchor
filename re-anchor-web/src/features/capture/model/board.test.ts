/**
 * 本文件职责：验证手动编辑与 AI 配置建议共用画板时的状态归约、撤销/重做合并、路由校验及共享规则影响范围计算。
 * 在界面/业务链路中的位置：src/features/capture/model/ 的单元测试，覆盖 board.ts 全部状态流转规则。
 */

import { describe, it, expect } from 'vitest'
import {
  emptyListing,
  type ConfigResult,
  type PickedTarget,
  type Target,
} from '../../../lib/contracts'
import {
  affected,
  applyAdvice,
  changeEntry,
  commit,
  forAssistant,
  initialBoard,
  pickedEntry,
  routePayload,
  routeProblem,
  step,
  type History,
} from './board'

const url = 'https://site.example/video/123?from=top'
const data = emptyListing()
const empty = initialBoard(data, url, {})

/** 构造简单单元素点选目标测试夹具。 */
function pick(name: string): PickedTarget {
  return {
    name,
    intent: name,
    fingerprint: { intent: name, target: { css: ['.' + name], cardinality: 'one' } },
    candidates: [],
  }
}

const first = { ...empty, targets: [pickedEntry(pick('点赞'))] }
const advice: ConfigResult = {
  status: 'found',
  action: 'append',
  picks: [pick('投币'), pick('收藏')],
  unresolved: [],
  reason: '追加两个按钮',
  source: 'fixture',
}
const all = '^https://site[.]example/video/[0-9]+(?:[?#].*)?$'

describe('手动与对话共用一份配置', () => {
  it('新目标默认遮罩，重新点选保留原方式，明确指定的方式优先', () => {
    expect(first.targets[0].mask).toBe('overlay')
    const explicit = applyAdvice(empty, { ...advice, mask: 'transparent' })
    expect(explicit.targets.map((entry) => entry.mask)).toEqual(['transparent', 'transparent'])
    expect(pickedEntry(pick('重新点选'), explicit.targets[0]).mask).toBe('transparent')
  })
  it('只询问解释时保持原对象，不制造撤销记录', () => {
    expect(applyAdvice(first, { ...advice, status: 'update', action: 'update', picks: [] })).toBe(
      first,
    )
  })
  it('替换请求没有找到全部目标时，保留原有对应关系', () => {
    expect(() =>
      applyAdvice(first, { ...advice, action: 'replace', unresolved: ['点赞'] }),
    ).toThrow('没有覆盖')
    expect(first.targets[0].name).toEqual('点赞')
  })
  it('无点选时可由 AI 建稿，手动改动同步进入下一轮上下文', () => {
    const created = applyAdvice(empty, advice)
    const next = changeEntry(created, { name: '工具栏投币', mask: 'transparent' })
    expect(forAssistant(next)).toMatchObject({
      activeIndex: 0,
      pattern: empty.route.pattern,
      targets: [
        { name: '工具栏投币', mask: 'transparent' },
        { name: '收藏', mask: 'overlay' },
      ],
    })
    expect(advice.picks[0].name).toBe('投币')
  })
  it('手动连续输入可一次撤销，AI 一轮追加和改网址也只占一次历史', () => {
    const start: History = { past: [], present: first, future: [] }
    const a = commit(start, changeEntry(first, { name: '点赞键' }), 'name0')
    const b = commit(a, changeEntry(a.present, { name: '点赞键 1' }), 'name0')
    const c = commit(b, applyAdvice(b.present, { ...advice, pattern: all }))
    expect(c.present.targets.map((t) => t.name)).toEqual(['点赞键 1', '投币', '收藏'])
    expect(c.present.route.pattern).toBe(all)
    expect(c.past).toHaveLength(2)
    const undo = step(c, true)
    expect(undo.present).toBe(b.present)
    expect(step(undo, false).present).toBe(c.present)
    expect(step(undo, true).present).toBe(first)
    expect(commit(undo, first).future).toEqual([])
  })
  it('只改收藏，指纹和其他目标保持原样', () => {
    const three = applyAdvice(first, advice)
    const next = applyAdvice(three, {
      ...advice,
      status: 'update',
      action: 'update',
      picks: [],
      indices: [2],
      mask: 'blur',
    })
    expect(next.targets.map((e) => e.mask)).toEqual(['overlay', 'overlay', 'blur'])
    expect(next.targets[2].pick).toBe(three.targets[2].pick)
    expect(next.targets[1]).toBe(three.targets[1])
    const remove = applyAdvice(next, {
      ...advice,
      status: 'update',
      action: 'remove',
      picks: [],
      indices: [0],
    })
    expect(remove.targets.map((t) => t.name)).toEqual(['投币', '收藏'])
    expect(remove.active).toBe(0)
  })
  it('澄清、不存在、无效索引和超量目标不得直接修改', () => {
    for (const status of ['absent', 'clarify'] as const)
      expect(applyAdvice(first, { ...advice, status, pattern: '.*' })).toBe(first)
    expect(() => applyAdvice(first, { ...advice, indices: [2] })).toThrow()
    expect(() => applyAdvice(first, { ...advice, picks: Array(32).fill(pick('新增')) })).toThrow()
    expect(first.targets).toHaveLength(1)
  })
  it('无效正则和不匹配的地址不能保存', () => {
    for (const pattern of ['[', '^https://other[.]example/']) {
      const next = applyAdvice(first, {
        ...advice,
        action: 'update',
        status: 'update',
        picks: [],
        pattern,
      })
      expect(routeProblem(next, data, url)).toBeTruthy()
    }
    expect(routeProblem(first, data, url)).toBe('')
  })
  it('编辑既有目标保留修订号，共享规则默认只影响当前目标', () => {
    const rule = { id: 'R1', policyId: 'P1', name: '播放页', pattern: empty.route.pattern }
    const target: Target = {
      id: 'T1',
      ruleId: rule.id,
      revision: 7,
      name: '点赞',
      enabled: true,
      url,
      mask: 'blur',
      fingerprint: pick('点赞').fingerprint,
    }
    const other = { ...target, id: 'T2', name: '收藏' }
    const saved = {
      ...data,
      policies: [{ id: rule.policyId, name: '策略', envId: 'env', enabled: true }],
      rules: [rule],
      targets: [target, other],
    }
    const board = initialBoard(saved, url, { replace: target })
    const replaced = applyAdvice(board, {
      ...advice,
      action: 'replace',
      pattern: all,
      picks: [pick('大拇指')],
    })
    expect(replaced.targets[0]).toMatchObject({ id: 'T1', revision: 7, mask: 'blur' })
    expect(affected(replaced, saved)).toEqual([other])
    expect(routePayload('env', replaced.route)).toMatchObject({
      ruleId: rule.id,
      policyId: rule.policyId,
      expectedPattern: rule.pattern,
      scope: 'current',
      pattern: all,
    })
    expect(() => applyAdvice(board, { ...advice, status: 'update', action: 'remove' })).toThrow()
  })
})
