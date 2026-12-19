/**
 * @file CSS-First 单轮选择器 Agent 编排器（`assistSelector`）单元测试（Node `node:test`）。
 *
 * 【本文件职责】
 * 验证 `dist/ai/selector.js` 严格遵守“单轮请求 + 单次轻量实测 + 零暗箱自动重试”契约：
 * 1. `status === 'ready'` 时仅调用一次 `/analyze`（`operation: 'selector'`）和一次 `selector.test`；
 * 2. 当 `selector.test` 返回 `count: 0`（如已收起的 hover 浮层）时，原样透明返回 `liveCount: 0` 而不重试；
 * 3. 当 `selector.test` 报 CSS 语法错误时，直接透传 `syntaxError` 而不暗箱重试；
 * 4. `status === 'clarify'` 时直接返回澄清选项，跳过 `selector.test`。
 */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { assistSelector } = require('../dist/ai/selector')

function makePage({ context, testResult, url = 'https://github.com/' }) {
  const calls = []
  const page = {
    main: { tab: 1, frame: 0, documentEpoch: 'ep-1' },
    wc: {
      isDestroyed: () => false,
      getURL: () => url,
    },
    async viewport() {
      return { toJPEG: () => Buffer.from('fake-jpeg') }
    },
    async command(method, payload) {
      calls.push({ method, payload })
      if (method === 'selector.context') return context
      if (method === 'selector.test') return testResult
      throw Error('unexpected command: ' + method)
    },
  }
  return { page, calls }
}

test('ready 场景：单轮调用 /analyze(selector) 并执行一次 selector.test 透传实时命中数', async (t) => {
  const originalFetch = global.fetch
  let fetchCount = 0
  let sentBody
  global.fetch = async (_url, init) => {
    fetchCount++
    sentBody = JSON.parse(init.body)
    return Response.json({
      status: 'ready',
      source: 'external',
      message: '已定位包含大标题的整个介绍区。',
      selector: '.Intro__content__klpGdB',
      textFilter: { op: 'contains', value: 'Software' },
      name: '顶部介绍区',
    })
  }
  t.after(() => {
    global.fetch = originalFetch
  })

  const { page, calls } = makePage({
    context: {
      domTree: '<main><div class="Intro__content__klpGdB"><h1>Software</h1></div></main>',
      pickedContextHtml: '<h1 data-ra-picked="1">Software</h1>',
    },
    testResult: {
      ok: true,
      count: 1,
      rule: {
        schemaVersion: 2,
        enginePolicy: 'css-v1',
        intent: '顶部介绍区',
        scope: { roots: [] },
        selector: '.Intro__content__klpGdB',
        textFilter: { op: 'contains', value: 'Software' },
      },
    },
  })

  const res = await assistSelector(
    page,
    {
      intent: '包含大标题的整个介绍区',
      url: 'https://github.com/',
      currentSelector: 'h1[data-hpc="true"]',
    },
    () => true,
  )

  assert.equal(fetchCount, 1)
  assert.equal(sentBody.operation, 'selector')
  assert.equal(sentBody.currentSelector, 'h1[data-hpc="true"]')
  assert.ok(sentBody.pickedContextHtml.includes('data-ra-picked="1"'))
  assert.deepEqual(
    calls.map((c) => c.method),
    ['selector.context', 'selector.test'],
  )
  assert.equal(res.status, 'ready')
  assert.equal(res.liveCount, 1)
  assert.equal(res.rule.selector, '.Intro__content__klpGdB')
})

test('已收起 hover 浮层场景：liveCount === 0 透明透传且绝不触发二次重试', async (t) => {
  const originalFetch = global.fetch
  let fetchCount = 0
  global.fetch = async () => {
    fetchCount++
    return Response.json({
      status: 'ready',
      source: 'external',
      message: '已根据点选时的菜单片段生成规则。',
      selector: '.hover-menu-panel .menu-item[data-action="delete"]',
      name: '删除菜单项',
    })
  }
  t.after(() => {
    global.fetch = originalFetch
  })

  const { page, calls } = makePage({
    context: { domTree: '<header></header>' },
    testResult: {
      ok: true,
      count: 0,
      rule: {
        schemaVersion: 2,
        enginePolicy: 'css-v1',
        intent: '删除菜单项',
        scope: { roots: [] },
        selector: '.hover-menu-panel .menu-item[data-action="delete"]',
      },
    },
  })

  const res = await assistSelector(
    page,
    {
      intent: '把整个删除菜单项屏蔽',
      url: 'https://github.com/',
      pickedContextHtml:
        '<div class="hover-menu-panel"><button data-action="delete">删除</button></div>',
    },
    () => true,
  )

  assert.equal(fetchCount, 1)
  assert.equal(calls.filter((c) => c.method === 'selector.test').length, 1)
  assert.equal(res.status, 'ready')
  assert.equal(res.liveCount, 0)
  assert.equal(res.syntaxError, undefined)
})

test('语法错误与 clarify 场景：语法错直接透传、clarify 跳过浏览器测试', async (t) => {
  const originalFetch = global.fetch
  let fetchCount = 0
  t.after(() => {
    global.fetch = originalFetch
  })

  // 场景 A：语法错误
  global.fetch = async () => {
    fetchCount++
    return Response.json({
      status: 'ready',
      source: 'external',
      message: '尝试生成选择器',
      selector: '.card:has([broken',
    })
  }
  const a = makePage({
    context: { domTree: '<div class="card"></div>' },
    testResult: { ok: false, syntaxError: 'SyntaxError: invalid selector' },
  })
  const resA = await assistSelector(
    a.page,
    { intent: '屏蔽卡片', url: 'https://github.com/' },
    () => true,
  )
  assert.equal(fetchCount, 1)
  assert.equal(resA.liveCount, 0)
  assert.match(resA.syntaxError, /SyntaxError/)

  // 场景 B：clarify 直接返回，不调用 selector.test
  global.fetch = async () => {
    fetchCount++
    return Response.json({
      status: 'clarify',
      source: 'external',
      message: '页面上有两个同类区域，请确认范围：',
      questions: ['你想屏蔽顶部导航还是正文区？'],
      options: ['顶部导航', '正文区'],
    })
  }
  const b = makePage({
    context: { domTree: '<nav></nav><main></main>' },
    testResult: { ok: true, count: 1, rule: {} },
  })
  const resB = await assistSelector(
    b.page,
    { intent: '屏蔽那个区域', url: 'https://github.com/' },
    () => true,
  )
  assert.equal(fetchCount, 2)
  assert.deepEqual(
    b.calls.map((c) => c.method),
    ['selector.context'],
  )
  assert.equal(resB.status, 'clarify')
  assert.deepEqual(resB.options, ['顶部导航', '正文区'])
})
