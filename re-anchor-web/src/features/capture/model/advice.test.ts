/**
 * 本文件职责：全面测试 AI 配置建议审查（inspectAdvice）、预览后裁决（reviewTargets）、单轮归一化（roundAdvice）及纠错边界（correction）。
 * 在界面/业务链路中的位置：src/features/capture/model/ 的核心单元测试，保障 AI 输出不会污染草稿或放行越界网址规则。
 */

import { describe, it, expect } from 'vitest'
import { emptyListing, type ConfigResult, type PickedTarget } from '../../../lib/contracts'
import { commit, initialBoard, pickedEntry, step, type Board, type History } from './board'
import { inspectAdvice, reviewTargets, roundAdvice } from './advice'
import { correctedSelection, previewFailure, selectionFailure } from './correction'

const url = 'https://www.example.com/video/BV1FtUpznEQM/?track=web&p=2'
const intent = '所有的视频都屏蔽这个'
const video = '^https://www[.]example[.]com/video/(?:BV[A-Za-z0-9]+|av[0-9]+)/?(?:[?#].*)?$'

/** 构造单元素点选目标夹具。 */
const entry = (name: string): PickedTarget => ({
  name,
  intent: name,
  fingerprint: { intent: name, target: { css: ['.' + name], cardinality: 'one' } },
  candidates: [],
})

const empty = initialBoard(emptyListing(), url, {})
const draft = { ...empty, targets: [pickedEntry(entry('点赞'))] }
const original: History = { past: [empty], present: draft, future: [{ ...draft, active: 1 }] }
const advice: ConfigResult = {
  status: 'update',
  action: 'update',
  source: 'external',
  reason: '已扩展到所有视频，修改成功。',
  picks: [],
  unresolved: [],
  pattern: video,
}

/** 断言 inspectAdvice 返回待验证的 Proposal 以便继续测试预览阶段。 */
function prepare(result = advice, board: Board = draft, instruction = intent) {
  const review = inspectAdvice(board, result, url, instruction)
  if (!('next' in review)) throw Error(review.content)
  return review
}

describe('区域选择与本地核对', () => {
  const found: ConfigResult = { ...advice, status: 'found', action: 'append', unresolved: ['栏目'] }
  it('选项只用于澄清，忽略夹带的修改', () => {
    const choices = [
      { id: 'a', label: '账号菜单' },
      { id: 'b', label: '分类标签' },
    ]
    const result = inspectAdvice(
      draft,
      { ...found, status: 'clarify', question: '哪一排？', choices, mask: 'blur' },
      url,
      intent,
    )
    expect(result).toEqual({
      verdict: 'skipped',
      reason: '需要补充说明。',
      content: '哪一排？',
      choices,
      canPickReference: true,
    })
  })
  it('AI 可请求网页参考，澄清既不改动当前目标也不用先创建目标', () => {
    const clarify: ConfigResult = {
      ...found,
      status: 'clarify',
      question: '你指的是哪个表格？',
      needsReference: true,
    }
    for (const board of [empty, draft]) {
      const outcome = inspectAdvice(board, clarify, url, intent)
      expect(outcome).toMatchObject({ verdict: 'skipped', canPickReference: true })
      expect(outcome).not.toHaveProperty('accepted')
    }
    expect(
      inspectAdvice(draft, { ...clarify, needsReference: false }, url, intent),
    ).not.toHaveProperty('canPickReference')
  })
  it('只对可修正的定位失败提出重试，不改用户明确选择', () => {
    const stale: ConfigResult = { ...found, issues: [{ name: '栏目', code: 'stale' }] }
    expect(inspectAdvice(empty, stale, url, intent)).toMatchObject({
      correction: { reason: 'stale', failedGroups: ['栏目'] },
    })
    expect(inspectAdvice(empty, { ...stale, pattern: '[' }, url, intent)).not.toHaveProperty(
      'correction',
    )
    expect(selectionFailure({ ...stale, source: 'choice' })).toBeUndefined()
    for (const code of ['sensitive', 'limit', 'surface'] as const)
      expect(selectionFailure({ ...found, issues: [{ name: '栏目', code }] })).toBeUndefined()
    expect(selectionFailure({ ...stale, picks: [entry('其他')] })).toBeUndefined()
    const proposal = prepare({ ...found, unresolved: [], picks: [entry('新导航')] })
    expect(previewFailure(proposal, 0)).toEqual({ reason: 'incomplete', failedGroups: ['新导航'] })
  })
  it('纠错不能额外改网址与屏蔽方式，仍未识别整组就停下追问', () => {
    const next: ConfigResult = {
      ...found,
      picks: [entry('栏目')],
      unresolved: [],
      mask: 'blur',
      pattern: '.*',
    }
    expect(correctedSelection({ ...found, mask: 'overlay' }, next)).toMatchObject({
      mask: 'overlay',
      pattern: video,
    })
    expect(correctedSelection(found, { ...next, action: 'replace', indices: [0] }).status).toBe(
      'clarify',
    )
    expect(correctedSelection(found, { ...next, fragmented: '栏目' }).status).toBe('clarify')
    // 单目标草稿首次未解析出 picks（action=append 或 indices=[0]）时，经 roundAdvice 归一化后与二次成功替换对齐，不再误拒
    const firstFailed = roundAdvice(draft, { ...found, picks: [], action: 'append', indices: [0] })
    const secondFixed = roundAdvice(draft, {
      ...found,
      picks: [entry('编辑首段')],
      unresolved: [],
      action: 'replace',
      indices: undefined,
    })
    expect(correctedSelection(firstFailed, secondFixed)).toMatchObject({
      status: 'found',
      action: 'replace',
      picks: [entry('编辑首段')],
    })
  })
})

describe('应用 AI 建议前检查网址与目标', () => {
  it.each([
    ['^https://www(?!xxx)question我误入了无意义字符串，需重写', '没有匹配当前页面'],
    ['[', '正则语法错误'],
    [' ', '填写网址正则'],
    ['^https://www[.]example[.]com/articles/', '没有匹配当前页面'],
    ['.*', '其他网站'],
    ['^https?://[^/]+/video/', '其他网站'],
    ['^https://www.example.com/video/', '其他网站'],
    ['x'.repeat(4097), '4096'],
  ])('拒绝错误范围 #%#，整轮不写入', (pattern, reason) => {
    const review = inspectAdvice(draft, { ...advice, pattern, mask: 'blur' }, url, intent)
    if ('next' in review) throw Error('不应进入预览')
    expect(review.verdict).toBe('rejected')
    expect(review.content).toContain(reason)
    expect(review.content).toContain('未修改草稿')
    expect(review.content).not.toContain('修改成功')
    expect(review.reason).not.toContain('track=')
    expect(review.accepted).toBeUndefined()
    expect(draft.route.pattern).toBe(empty.route.pattern)
    expect(draft.targets[0].mask).toBe('overlay')
    expect(step(original, false).present).toBe(original.future[0])
  })
  it('明确要求所有网站时，允许跨站范围，不能误读否定句', () => {
    const all = { ...advice, pattern: '^https?://.+/video/' }
    expect(prepare(all, draft, '所有网站的视频页都要').next.route.pattern).toBe(all.pattern)
    expect(inspectAdvice(draft, all, url, '不要影响所有网站')).toMatchObject({
      verdict: 'rejected',
    })
  })
  it('正确的视频范围持有临时建议直到预检通过，核验后单次应用，保留指纹和历史', () => {
    const proposal = prepare()
    expect(reviewTargets(proposal, {})).toBeUndefined()
    const outcome = reviewTargets(proposal, { valid: {} })
    expect(outcome?.verdict).toBe('accepted')
    const updated = commit(original, outcome!.accepted!)
    expect(updated.present.route.pattern).toBe(video)
    expect(updated.present.targets[0]).toBe(draft.targets[0])
    expect(step(updated, true).present).toBe(draft)
    expect(updated.future).toEqual([])
  })
  it('预检失败时不应用，禁止显示模型成功文案或将底层错误写入日志', () => {
    const proposal = prepare({
      ...advice,
      status: 'found',
      action: 'append',
      picks: [entry('投币')],
    })
    const failed = reviewTargets(proposal, {
      problem: '当前目标未匹配，页面原文',
      diagnosis: '无法完成匹配验证。',
    })
    expect(failed?.verdict).toBe('rejected')
    expect(failed?.accepted).toBeUndefined()
    expect(failed?.content).toContain('当前目标')
    expect(failed?.content).not.toContain('修改成功')
    expect(failed?.reason).not.toContain('页面原文')
    expect(draft.targets).toHaveLength(1)
  })
  it('点选后收到 AI 的追加建议时，改为核对同一条目标并保留原屏蔽方式和网址', () => {
    const current = {
      ...draft,
      targets: [{ ...draft.targets[0], id: 'saved', revision: 3, mask: 'blur' as const }],
    }
    const replacement = entry('轮播右侧第一格')
    replacement.fingerprint.target.mode = 'position'
    const answer: ConfigResult = {
      status: 'found',
      action: 'append',
      source: 'external',
      reason: '已新增目标。',
      picks: [replacement],
      unresolved: [],
    }
    const proposal = prepare(answer, current, '换一换以后仍屏蔽第一格')
    expect(proposal.next.route).toBe(current.route)
    expect(proposal.next.targets).toHaveLength(1)
    expect(proposal.next.targets[0]).toMatchObject({
      id: 'saved',
      revision: 3,
      mask: 'blur',
      pick: replacement,
    })
    expect(reviewTargets(proposal, { valid: {} })?.content).toContain('当前目标')
    expect(reviewTargets(proposal, { valid: {} })?.content).not.toContain('新增')
    expect(
      roundAdvice(current, { ...answer, action: 'replace', indices: [0] }).indices,
    ).toBeUndefined()
  })
  it('多个独立候选、未完全定位的候选和明确追加都不会改写本轮', () => {
    const answer: ConfigResult = {
      status: 'found',
      action: 'append',
      source: 'external',
      reason: '已找到目标。',
      picks: [entry('投币')],
      unresolved: [],
    }
    for (const multi of [
      { ...answer, picks: [entry('投币'), entry('收藏')] },
      { ...answer, unresolved: ['收藏'] },
    ])
      expect(inspectAdvice(draft, multi, url, '屏蔽投币和收藏')).toMatchObject({
        verdict: 'rejected',
      })
    expect(inspectAdvice(draft, answer, url, '追加投币')).toMatchObject({
      verdict: 'skipped',
      content: expect.stringContaining('加入采集清单'),
    })
  })
  it('没有可验证的目标时不展示模型的成功声明', () => {
    const review = inspectAdvice(
      empty,
      { ...advice, status: 'found', action: 'append', unresolved: ['点赞'] },
      url,
      intent,
    )
    if ('next' in review) throw Error('没有可供预检的目标')
    expect(review.verdict).toBe('rejected')
    expect(review.content).toContain('点赞')
    expect(review.content).not.toContain('修改成功')
  })
  it('澄清不触发修改；重复当前网址时不宣称已修改', () => {
    expect(
      inspectAdvice(
        empty,
        { ...advice, status: 'clarify', pattern: '[', question: '你指哪个按钮？' },
        url,
        intent,
      ),
    ).toMatchObject({ verdict: 'skipped' })
    const same = inspectAdvice(draft, { ...advice, pattern: draft.route.pattern }, url, intent)
    expect(same).toMatchObject({ verdict: 'skipped', content: '当前草稿没有变化。' })
  })
})
