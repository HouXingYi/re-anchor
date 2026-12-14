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
