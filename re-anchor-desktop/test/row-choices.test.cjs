/**
 * @file AI 辅助采集编排、行级澄清降级与防脏核验单元测试（Node `node:test`）。
 *
 * 【本文件职责】
 * 围绕 `clarifyRows()`、`fragmentedRegion()` 与 `assist()` 验证 AI 辅助主链路的全部核心守卫：
 * 1. 顶部多排导航栏模糊描述与二级导航限定时的行级澄清逻辑；
 * 2. 模型调用失败时仅针对符合条件的当前页给出本地行级候选，绝不自动改草稿或跨页回写；
 * 3. 模型等待期间同一文档重连握手可放行，而 `documentEpoch` 变更或切换标签页必须拦截拒绝；
 * 4. 过滤搜索子区域/跨框架/侧边栏干扰项、单目标模式下多分组转澄清、碎片化公共容器检测；
 * 5. 参考元素与当前草稿的独立核验（含 `STALE_REFERENCE` 退回重新点选），以及收起悬浮参考的 300 元素预算与祖先链保全。
 *
 * 【在测试链路中的上下游位置】
 * - 运行环境：Node.js 单元测试进程（`pnpm --filter @re-anchor/desktop run test`）。
 * - 被测产物：`dist/ai/row-choices.js`（源自 `src/ai/row-choices.ts`）与 `dist/ai/configure.js`（源自 `src/ai/configure.ts`）。
 */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { clarifyRows } = require('../dist/ai/row-choices')
const { fragmentedRegion, assist } = require('../dist/ai/configure')

/** 构造用于测试的顶部横向区域索引节点。 */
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
  // 非纯位置类请求、已有草稿或纠偏请求不得触发本地降级，必须原样抛出模型错误。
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
  // 若请求期间页面失活，必须在失败降级分支同样触发防脏校验拒绝。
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

test('只发送重新发现的点选线索，多个独立目标不进入本轮草稿', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const url = 'https://example.org/'
  const layerId = 'original-layer'
  const selection = { id: filter.id, name: filter.name, role: filter.role, rect: filter.rect }
  const page = {
    wc: { getURL: () => url, isDestroyed: () => false },
    main: { tab: 4, frame: 0, documentEpoch: 'current' },
    command: async (method, input) => {
      assert.equal(method, 'capture.discover')
      assert.equal(input.id, layerId)
      return { elements: nodes, truncated: false, selection }
    },
    viewport: async () => ({ toJPEG: () => Buffer.from('example') }),
  }
  global.fetch = async (_url, request) => {
    const payload = JSON.parse(request.body)
    assert.equal(payload.singleTarget, true)
    assert.deepEqual(payload.selection, selection)
    assert.equal('selectedLayerId' in payload, false)
    assert.equal('verifiedLayerId' in payload, false)
    return Response.json({
      status: 'found',
      source: 'external',
      groups: [
        { name: '分类栏', ids: [filter.id] },
        { name: '搜索框', ids: [search.id] },
      ],
    })
  }
  const advice = await assist(
    page,
    {
      intent: '屏蔽分类栏和搜索框',
      url,
      selectedLayerId: layerId,
      verifiedLayerId: layerId,
      singleTarget: true,
    },
    () => true,
  )
  assert.equal(advice.status, 'clarify')
  assert.deepEqual(advice.picks, [])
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

test('参考和当前草稿独立核验，继续原意图且仅解析助手选定的范围', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const url = 'https://example.org/'
  const intent = '屏蔽这组的前两个卡位'
  const layerId = 'current-layer'
  const referenceId = 'sample-layer'
  const { id, name, role, rect } = category
  const reference = { id, name, role, rect }
  const groups = [{ name: '前两个卡位', ids: [header.id, filter.id] }]
  let discovered = true
  let referenceMoved = false
  let requests = 0
  let resolutions = 0
  const page = {
    wc: { getURL: () => url, isDestroyed: () => false },
    main: { tab: 4, frame: 0, documentEpoch: 'current' },
    command: async (method, input) => {
      if (method === 'capture.discover') {
        assert.equal(input.id, layerId)
        assert.equal(input.referenceId, referenceId)
        return { elements: nodes, truncated: false, reference: discovered ? reference : undefined }
      }
      assert.equal(method, 'capture.resolve')
      assert.deepEqual(input, { groups, intent, selectedLayerId: layerId, referenceId })
      if (referenceMoved) throw Error('STALE_REFERENCE')
      resolutions++
      return { picks: [{ ids: groups[0].ids }], unresolved: [] }
    },
    viewport: async () => ({ toJPEG: () => Buffer.from('example') }),
  }
  global.fetch = async (_url, request) => {
    requests++
    const payload = JSON.parse(request.body)
    assert.deepEqual(payload.reference, reference)
    assert.equal(payload.intent, intent)
    assert.equal('referenceId' in payload, false)
    assert.equal('layerId' in payload.reference, false)
    if (requests === 1)
      return Response.json({
        status: 'clarify',
        source: 'external',
        needsReference: true,
        groups: [],
      })
    return Response.json({ status: 'found', source: 'external', groups, action: 'replace' })
  }
  const input = {
    url,
    intent,
    singleTarget: true,
    draft: { activeIndex: 0, targets: [{ fingerprint: {} }] },
    selectedLayerId: layerId,
    verifiedLayerId: layerId,
    reference: { layerId: referenceId },
  }
  const clarification = await assist(page, input, () => true)
  assert.equal(clarification.needsReference, true)
  assert.deepEqual(clarification.picks, [])
  assert.equal(resolutions, 0)
  assert.deepEqual((await assist(page, input, () => true)).picks, [{ ids: groups[0].ids }])
  assert.equal(resolutions, 1)

  referenceMoved = true
  const moved = await assist(page, input, () => true)
  assert.equal(moved.needsReference, true)
  assert.deepEqual(moved.picks, [])
  assert.equal(resolutions, 1)

  discovered = false
  const stale = await assist(page, input, () => true)
  assert.equal(stale.needsReference, true)
  assert.deepEqual(stale.picks, [])
  assert.equal(requests, 3)
  assert.equal(resolutions, 1)
})

test('收起的悬浮参考使用已核验的现场，保留有界索引和当前点选', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const url = 'https://example.org/'
  const child = { ...category, parentId: filter.id }
  const elements = [
    child,
    ...Array.from({ length: 298 }, (_, i) => ({ ...header, id: `p_x${i}` })),
    filter,
  ]
  const popup = { ...header, id: 'p_popup', name: '发布工具' }
  const viewport = 'data:image/jpeg;base64,at-pick-time'
  const page = {
    wc: { getURL: () => url, isDestroyed: () => false },
    main: { tab: 4, frame: 0, documentEpoch: 'current' },
    attested: async (id) => {
      assert.equal(id, popup.id)
      return { snapshot: { viewport }, selection: popup, visible: false }
    },
    command: async (method, input) => {
      assert.equal(method, 'capture.discover')
      assert.equal(input.referenceId, undefined)
      return { elements, truncated: false, selection: child }
    },
    viewport: async () => assert.fail('use the verified open-popup screenshot'),
  }
  global.fetch = async (_url, request) => {
    const payload = JSON.parse(request.body)
    assert.equal(payload.selection.id, child.id)
    assert.equal(payload.reference.id, popup.id)
    assert.equal(payload.reference.evidenceId, undefined)
    assert.equal(payload.snapshot.viewport, viewport)
    // 校验 300 上限截断时仍完整保留了当前点选的祖先链（filter）以及悬浮参考（popup）。
    assert.equal(payload.elements.length, 300)
    assert.equal(payload.truncated, true)
    assert.ok(payload.elements.some(({ id }) => id === filter.id))
    assert.ok(payload.elements.some(({ id }) => id === popup.id))
    return Response.json({ status: 'clarify', source: 'external', groups: [] })
  }
  const result = await assist(
    page,
    { url, intent: '屏蔽发布工具旁边的链接', reference: { evidenceId: popup.id } },
    () => true,
  )
  assert.deepEqual(result.picks, [])
})

test('模型返回结构化 strategy 时，即使草稿待确认也透传 selectedLayerId 和 strategy 到扩展解析', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const url = 'https://www.bilibili.com/'
  const card = {
    id: 'p_layer0',
    kind: 'region',
    role: 'group',
    name: '列表卡片',
    region: '',
    context: '重复卡片 · 第 3 张 / 共 20 张',
    rect: { x: 300, y: 580, width: 245, height: 213 },
  }
  const calls = []
  const page = {
    wc: { getURL: () => url, isDestroyed: () => false },
    main: { tab: 4, frame: 0, documentEpoch: 'current' },
    command: async (method, payload) => {
      calls.push({ method, payload })
      if (method === 'capture.discover')
        return { elements: [card], truncated: false, selection: card }
      assert.equal(method, 'capture.resolve')
      assert.equal(payload.selectedLayerId, 'layer_card_3')
      assert.deepEqual(payload.strategy, {
        mode: 'condition',
        contains: '广告',
        expandToCard: true,
      })
      return {
        picks: [
          { name: '广告卡片', ids: [card.id], intent: '广告卡片', fingerprint: {}, candidates: [] },
        ],
        unresolved: [],
      }
    },
    viewport: async () => undefined,
  }
  global.fetch = async () =>
    Response.json({
      status: 'found',
      action: 'replace',
      reason: '按广告筛选卡片',
      source: 'external',
      groups: [{ name: '广告卡片', ids: [card.id] }],
      strategy: { mode: 'condition', contains: '广告', expandToCard: true },
    })
  const result = await assist(
    page,
    {
      url,
      intent: '只屏蔽带广告标签的卡片',
      singleTarget: true,
      selectedLayerId: 'layer_card_3',
      draft: { pattern: '^https://www\\.bilibili\\.com/$', activeIndex: 0, targets: [] },
    },
    () => true,
  )
  assert.equal(result.status, 'found')
  assert.equal(result.picks.length, 1)
  assert.equal(calls.filter((c) => c.method === 'capture.resolve').length, 1)
})
