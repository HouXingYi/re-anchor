const { chromium } = require('playwright')
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { startFixtures, scenarios, baseline } = require('../dist/index.cjs')

let server, browser
before(async () => {
  server = await startFixtures(0)
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  server?.close()
})
test('七步履约可复位，鼠标和键盘真实触发业务回调', async (t) => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(server.origin)
  for (const name of ['待发货', '北岸直营店', '2', '更多', '查看详情', '包裹明细', '包裹 01']) {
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
test('两层跨域 Frame 与双开放根', async (t) => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(server.origin + '/frame')
  const detail = page.frameLocator('#level0').frameLocator('#level1')
  await detail.locator('article').first().waitFor({ timeout: 4000 })
  assert.equal(await detail.locator('article').count(), 3)
  assert.equal(new Set(page.frames().map((f) => new URL(f.url()).origin)).size, 3)
})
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
    if (c.id === 'drift') assert.equal(source, 'local')
  })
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
