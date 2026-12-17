/**
 * 本文件职责：
 * 合成测试站点交互流程、静态快照净化与 `@re-anchor/matcher` 14 场景回归测试套件（基于 `node:test` 与 Playwright）。
 *
 * 在本地验证/回归测试中的作用：
 * 作为 `pnpm --filter @re-anchor/testing run test` 的主验证套件，端到端覆盖：
 * - 七步履约业务状态机流转、鼠标/键盘真实回调观测与重置；
 * - 两层真实跨源 iframe + 双层 Open Shadow DOM 嵌套访问；
 * - 自由浏览版本切换与 `?case=` 显式用例的参数隔离；
 * - 静态 DOM 树白名单重建、危险标签/属性拦截与截断/跨根拒绝；
 * - 同构模块标题消歧、包裹 `<label>` 按钮可访问名称区分、14 项 SDK 回归场景以及冻结 HTML 沙箱校验。
 */
const { chromium } = require('playwright')
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { startFixtures, scenarios, baseline } = require('../dist/index.cjs')

// 整个测试套件复用同一组随机端口合成站点与单个无头 Chromium 实例以加速执行。
let server, browser
before(async () => {
  server = await startFixtures(0)
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  server?.close()
})

// 验证完整的七步人工交互流转、商品与地址回调采集（含鼠标点击与回车键触发）以及“重置”复位能力。
test('七步履约可复位，鼠标和键盘真实触发业务回调', async (t) => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(server.origin)
  for (const name of ['待发货', '北岸直营店', '2', '更多', '查看详情', '包裹明细', '包裹 01']) {
    // 第 2 页有多行“更多”按钮，需限定在主验证订单 1042 所在行。
    const root = name === '更多' ? page.locator('[data-order$="1042"]') : page
    await root.getByRole('button', { name, exact: true }).click({ timeout: 2500 })
  }
  assert.deepEqual(
    await page.locator('[data-item]').evaluateAll((ns) => ns.map((n) => n.dataset.item)),
    ['CB-201', 'CH-065', 'PO-110'],
  )
  await page.locator('article').first().getByRole('button').click()
  await page.locator('.address-card button').press('Enter')
  assert.deepEqual(JSON.parse(await page.locator('body').getAttribute('data-callbacks')), [
    'CB-201',
    'address',
  ])
  await page.getByText('重置').click()
  assert.equal(await page.locator('article').count(), 0)
})

// 验证 `/frame` 路由确实构造出 3 个不同端口来源（origin）的两层跨源 iframe，并在最内层挂载双层 Open Shadow DOM。
test('两层跨域 Frame 与双开放根', async (t) => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(server.origin + '/frame')
  const detail = page.frameLocator('#level0').frameLocator('#level1')
  await detail.locator('article').first().waitFor({ timeout: 4000 })
  assert.equal(await detail.locator('article').count(), 3)
  assert.equal(new Set(page.frames().map((f) => new URL(f.url()).origin)).size, 3)
})

// 验证自由浏览模式的 localStorage 版本持久化不会污染显式 `?case=` 用例，且显式模式下隐藏版本选择器。
test('切换版本只影响自由浏览，显式场景保留独立预期', async (t) => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(server.origin)
  await Promise.all([page.waitForEvent('load'), page.getByLabel('模拟版本').selectOption('growth')])
  assert.equal(await page.getByLabel('模拟版本').inputValue(), 'growth')
  await page.goto(server.origin + '/?ready=1&case=baseline')
  assert.equal(await page.locator('article').count(), 3)
  assert.equal(await page.locator('#version').count(), 0)
})

// 验证结构化树快照挂载时自动剥离 `<script>` 和 `onclick`，并拒绝被截断快照或含跨根路径的指纹。
test('静态样本只重建允许的节点与属性，拒绝截断树和跨根指纹', async (t) => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(server.origin + '/empty')
  const tree = {
    tag: 'section',
    attrs: { 'data-package': 'package-1' },
    children: [
      {
        tag: 'article',
        attrs: { class: 'product-row', 'data-item': 'A' },
        children: [
          {
            tag: 'button',
            text: '编辑',
            attrs: { class: 'item-edit', 'data-op': 'edit-item', onclick: 'unsafe()' },
          },
          { tag: 'script', text: 'unsafe()' },
        ],
      },
    ],
  }
  const run = (id, truncated = false) =>
    page.evaluate((input) => window.runFixture(input), {
      fingerprint: baseline('https://local.invalid', id),
      snapshot: { tree, truncated },
    })
  assert.deepEqual((await run('baseline')).actual, ['A'])
  assert.equal(await page.locator('body script, [onclick]').count(), 0)
  await assert.rejects(run('baseline', true), /截断/)
  await assert.rejects(run('shadow'), /跨根/)
})

// 验证带标题特征的同构模块：`verify` 模式仅精准命中唯一标题模块，而原始 `css` 对照会命中全部同构卡片；
// 当新增同名重复标题模块时，`verify` 模式应转为 `uncertain` 避免错选。
test('同构模块现场只命中一个标题，原始 CSS 对照保留不同标题', async (t) => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(server.origin + '/empty')
  const fingerprint = require('../../contracts/fingerprint/heading.json')
  const panel = (text) => ({
    tag: 'section',
    attrs: { class: 'panel' },
    children: [
      { tag: 'h2', text },
      { tag: 'a', text: '查看全部', attrs: { role: 'link' } },
    ],
  })
  const snapshot = { tree: { tag: 'main', children: [panel('新品推荐'), panel('热门榜单')] } }
  const run = (mode) =>
    page.evaluate((spec) => window.runFixture(spec), { fingerprint, snapshot, mode })
  assert.deepEqual((await run('verify')).actual, ['热门榜单'])
  assert.deepEqual((await run('css')).actual, ['新品推荐', '热门榜单'])
  snapshot.tree.children.push(panel('热门榜单'))
  assert.equal((await run('verify')).decision, 'uncertain')
})

// 验证 `<label>` 包裹同名“提交”按钮时，语义可访问名称能区分不同操作，而纯 CSS 对照保留两者实际名称。
test('静态现场中同名按钮按原生包裹标签区分，原始对照保留各自的实际名称', async (t) => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(server.origin + '/empty')
  const action = (text) => ({ tag: 'label', text, children: [{ tag: 'button', text: '提交' }] })
  const snapshot = {
    tree: { tag: 'section', children: [action('提交草稿'), action('提交订单')] },
  }
  const fingerprint = {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    intent: '只选提交订单',
    scope: { origin: 'https://local.invalid', pathPrefix: '/', roots: [] },
    target: {
      cardinality: 'one',
      css: ['button'],
      must: [{ kind: 'name', equals: '提交订单' }],
      exclude: [],
      signals: [],
    },
    verify: { ready: 'documentReady', coverage: 'target', empty: 'reject' },
  }
  const run = (mode) =>
    page.evaluate((spec) => window.runFixture(spec), { fingerprint, snapshot, mode })
  assert.deepEqual((await run('verify')).actual, ['提交订单'])
  assert.deepEqual((await run('css')).actual, ['提交草稿', '提交订单'])
})

// 遍历 `scenarios` 注册表中的全部 14 个核心场景，逐一在真实浏览器页面验证 SDK 匹配决策、业务键集合与本地恢复来源。
for (const c of scenarios)
  test('SDK / ' + c.name, async (t) => {
    const page = await browser.newPage()
    t.after(() => page.close())
    await page.goto(server.origin + '/?test=1&ready=1&case=' + c.id)
    const result = await page.evaluate(
      (fingerprint) => window.runFixture({ fingerprint }),
      baseline(server.origin, c.id),
    )
    const { decision, actual, source } = result
    // 结构改版、行内歧义与单项删除属于必须拒判/告警场景，禁止返回 matched。
    if (c.id === 'redesign' || c.id === 'duplicate' || c.id === 'deleted') {
      assert.ok(['mismatch', 'uncertain'].includes(decision), JSON.stringify(result))
      if (c.id === 'deleted') assert.deepEqual(actual, [])
      return
    }
    assert.equal(
      decision,
      c.id === 'empty' ? 'empty' : 'matched',
      JSON.stringify(result).slice(0, 300),
    )
    assert.deepEqual(actual.sort(), [...c.expected].sort())
    // 样式改名（drift）场景必须验证是通过本地语义信号恢复（`source === 'local'`）。
    if (c.id === 'drift') assert.equal(source, 'local')
  })

// 验证冻结 HTML 快照模式：以 `data-ra-id` 返回命中身份、彻底移除 script/iframe/onclick、阻断点击脚本执行，并核对 SDK 版本号。
test('冻结 HTML 保留节点身份、丢弃脚本与交互，遮蔽数量相等的误选', async (t) => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(server.origin + '/empty')
  const html =
    '<body><section data-package="package-1"><article class="product-row" data-item="A"><button data-ra-id="7" class="item-edit" data-op="edit-item" onclick="window.clicked=1">编辑</button><iframe src="/frame"></iframe><script>window.clicked=2</script></article></section></body>'
  const snapshot = { html, expected: ['99'] }
  const result = await page.evaluate((input) => window.runFixture(input), {
    fingerprint: baseline(server.origin, 'baseline'),
    snapshot,
  })
  assert.deepEqual(result.actual, ['7'])
  assert.equal(await page.locator('script,iframe,[onclick]').count(), 0)
  await page.locator('button').click()
  assert.equal(await page.evaluate(() => window.clicked), undefined)
  assert.equal(result.sdkVersion, '0.3.0')
})
