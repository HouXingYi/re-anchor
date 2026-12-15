const { chromium } = require('playwright')
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { startFixtures, blindCases } = require('../dist/index.cjs')

test('十二个无点选现场使用归档回答，逐个比较真实节点、分组和本地指纹', async (t) => {
  const fixtures = await startFixtures(0)
  t.after(() => fixtures.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1120, height: 860 } })
  const external = []
  page.on('request', (r) => {
    if (!r.url().startsWith(fixtures.origin + '/')) external.push(r.url())
  })
  assert.equal(blindCases.length, 12)
  for (const spec of blindCases) {
    await t.test(spec.name, async () => {
      const { id, instruction, archive, expected, separate, combine } = spec
      await page.goto(fixtures.origin + '/blind?id=' + id)
      const result = await page.evaluate(
        (args) => {
          window.indexBlind()
          return window.scoreBlind(args)
        },
        { instruction, expected, separate, combine, groups: archive.groups },
      )
      assert.equal(spec.status, archive.status)
      assert.ok(
        result.targetOK && result.groupOK && result.fingerprintOK !== false,
        JSON.stringify(result),
      )
      assert.equal(result.fingerprintOK === null, spec.status !== 'found')
      for (const [url, match] of spec.urlTests || [])
        assert.equal(new RegExp(archive.pattern).test(url), match)
    })
  }
  assert.deepEqual(external, [])
  await page.goto(fixtures.origin + '/empty')
  await page.evaluate(() =>
    window.markFrozen({
      html: '<button data-ra-id="b"><span data-ra-id="inner">目标</span></button><a data-ra-id="a" href="/navigation">链接</a>',
      expected: [],
    }),
  )
  await page.locator('span').click()
  await page.locator('a').click()
  await page.locator('a').click()
  assert.deepEqual(await page.evaluate(() => window.readMarked()), ['b'])
  assert.equal(page.url(), fixtures.origin + '/empty')
})
