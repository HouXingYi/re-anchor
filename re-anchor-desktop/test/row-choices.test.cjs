const { test } = require('node:test')
const assert = require('node:assert/strict')
const { clarifyRows } = require('../dist/row-choices')
const { fragmentedRegion, assist } = require('../dist/configure')

const row = (id, role, y, width = 890, x = 0) => ({
  kind: 'region',
  id,
  name: role,
  role,
  rect: { y, x, width, height: 48 },
})
const header = row('p_1', 'banner', 0)
const filter = row('p_2', 'tablist', 56, 450, 28)
const search = row('p_3', 'search', 0, 270, 100)
const category = {
  ...row('p_4', 'tab', 56, 55, 48),
  name: '直播',
  kind: undefined,
  parentId: filter.id,
}
const nodes = [filter, header, category, search, row('p_5', 'navigation', 56)]
const request = { intent: '屏蔽顶部导航' }
const guess = {
  source: 'external',
  status: 'found',
  groups: [{ name: '页眉', ids: ['p_1'] }],
  mask: 'blur',
  traceId: 'test',
}
test('模糊描述按行澄清，保留模型给出的有效选项和明确要求', () => {
  const result = clarifyRows(request, nodes, guess)
  assert.equal(result.status, 'clarify')
  assert.deepEqual(
    result.choices.map((c) => c.id),
    ['p_1', 'p_2'],
  )
  assert.match(result.choices[1].label, /直播/)
  assert.equal(result.traceId, 'test')
  assert.equal(result.mask, undefined)
  assert.deepEqual(result.groups, [])
  assert.deepEqual(clarifyRows(request, nodes, result), result)
  assert.equal(result.directChoice, true)
  assert.equal(
    clarifyRows({ ...request, draft: { targets: [{}] } }, nodes, result).directChoice,
    false,
  )
  for (const intent of ['屏蔽顶部搜索框', '屏蔽包含直播的导航栏'])
    assert.equal(clarifyRows({ intent }, nodes, guess), guess)
})
test('二级导航是对顶部导航的限定，误选两栏时先让用户核对', () => {
  const input = { intent: '屏蔽顶部导航 二级导航 有文字的部分' }
  const secondary = { ...guess, groups: [{ name: '分类', ids: [filter.id] }] }
  const both = { ...guess, groups: [...guess.groups, ...secondary.groups] }
  assert.equal(clarifyRows(input, nodes, both).status, 'clarify')
  assert.equal(clarifyRows(input, nodes, secondary), secondary)
  assert.equal(clarifyRows({ intent: '下面那排' }, nodes, secondary), secondary)
  assert.equal(clarifyRows({ intent: '下面那排' }, nodes, guess).status, 'clarify')
  assert.equal(clarifyRows({ intent: '同时屏蔽一级和二级导航' }, nodes, both), both)
})
test('未收到模型回复时只展示来自当前页的本地候选，绝不自动修改或跨页选择', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const url = 'https://example.org/'
  const page = {
    wc: { getURL: () => url, isDestroyed: () => false },
    main: {},
    command: async (method) => {
      assert.equal(method, 'capture.discover')
      return { elements: nodes, truncated: false }
    },
    viewport: async () => ({ toJPEG: () => Buffer.from('example') }),
  }
  const receipt = {
    mode: 'external',
    provider: 'kimi',
    attempted: true,
    errorCode: 'PROVIDER_NETWORK',
  }
  global.fetch = async () =>
    Response.json(
      { code: 'AI_UNAVAILABLE', message: '分析服务不可用' },
      {
        status: 503,
        headers: { 'x-ra-trace': Buffer.from(JSON.stringify(receipt)).toString('base64url') },
      },
    )
  const input = { intent: '屏蔽顶部导航 二级导航 有文字的部分', url }
  const result = await assist(page, input, () => true)
  assert.equal(result.status, 'clarify')
  assert.equal(result.directChoice, true)
  assert.match(result.question, /Kimi.*本地/)
  assert.deepEqual(
    result.choices.map((c) => c.id),
    [header.id, filter.id],
  )
  assert.deepEqual(result.picks, [])
  for (const other of [
    { ...input, intent: '设置为透明屏蔽' },
    { ...input, intent: '屏蔽表格第二行' },
    { ...input, draft: { targets: [{}] } },
    { ...input, correction: { reason: 'stale', failedGroups: [] } },
  ])
    await assert.rejects(
      assist(page, other, () => true),
      /Kimi/,
    )
  let active = true
  const fail = global.fetch
  global.fetch = async () => {
    active = false
    return fail()
  }
  await assert.rejects(
    assist(page, input, () => active),
    /页面已变化/,
  )
})
test('模型等待期间同一文档重新握手仍能核对，刷新或切换标签必须拒绝', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const url = 'https://example.org/'
  const route = { tab: 4, frame: 0, documentEpoch: 'current' }
  const page = {
    wc: { getURL: () => url, isDestroyed: () => false },
    main: route,
    command: async (method) =>
      method === 'capture.discover'
        ? { elements: nodes, truncated: false }
        : { picks: [{ ids: [filter.id] }], unresolved: [] },
    viewport: async () => ({ toJPEG: () => Buffer.from('example') }),
  }
  const run = (change) => {
    page.main = route
    global.fetch = async () => {
      page.main = { ...route, ...change }
      return Response.json({
        status: 'found',
        source: 'external',
        groups: [{ name: '分类', ids: [filter.id] }],
      })
    }
    return assist(page, { url, intent: '屏蔽分类栏' }, () => true)
  }
  assert.equal((await run({})).picks.length, 1)
  await assert.rejects(run({ documentEpoch: 'new' }), /页面已变化/)
  await assert.rejects(run({ tab: 9 }), /页面已变化/)
})
test('排除同一行的子区域、其他框架和侧栏', () => {
  for (const extra of [search, row('q_1', 'tablist', 58), row('p_4', 'navigation', 56, 240, 960)])
    assert.equal(clarifyRows(request, [header, extra], guess), guess)
})
test('只对同一组中有共同上级的异类控件检查整区', () => {
  const elements = [filter, category, { ...category, id: 'p_7', role: 'link' }]
  const group = { name: '导航栏', ids: ['p_4', 'p_7'] }
  assert.equal(fragmentedRegion({ elements }, [group], 2), '导航栏')
  assert.equal(fragmentedRegion({ elements }, [group], 1), undefined)
  assert.equal(fragmentedRegion({ elements }, [group, group], 2), undefined)
  assert.equal(
    fragmentedRegion(
      { elements: elements.map((e) => ({ ...e, parentId: undefined })) },
      [group],
      2,
    ),
    undefined,
  )
})
