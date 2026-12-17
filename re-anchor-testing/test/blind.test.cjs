/**
 * 本文件职责：
 * 12 个无点选盲测场景的离线归档回放测试与冻结页交互标注回归测试（基于 `node:test` 与 Playwright）。
 *
 * 在本地验证/回归测试中的作用：
 * 作为 `pnpm --filter @re-anchor/testing run test` 的盲测回归套件：
 * - 严格监测页面请求，确保全程零外网流量、仅依赖本地合成站点与 `responses.json` 归档回答；
 * - 逐例校验扩展侧索引重建、分组解析、本地指纹二次重匹配及 URL 正则范围匹配；
 * - 验证隔离冻结页的 `markFrozen` / `readMarked` 控件归一选择与链接导航阻断能力。
 */
const { chromium } = require('playwright')
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { startFixtures, blindCases } = require('../dist/index.cjs')

test('十二个无点选现场使用归档回答，逐个比较真实节点、分组和本地指纹', async (t) => {
  const fixtures = await startFixtures(0)
  t.after(() => fixtures.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  // 固定视口尺寸与原始盲测采集一致，保证布局分组与可见性判定可复现。
  const page = await browser.newPage({ viewport: { width: 1120, height: 860 } })
  // 记录所有非本地合成站点来源的请求，末尾断言必须为空以保证完全离线运行。
  const external = []
  page.on('request', (r) => {
    if (!r.url().startsWith(fixtures.origin + '/')) external.push(r.url())
  })
  assert.equal(blindCases.length, 12)
  for (const spec of blindCases) {
    await t.test(spec.name, async () => {
      const { id, instruction, archive, expected, separate, combine } = spec
      await page.goto(fixtures.origin + '/blind?id=' + id)
      // 在合成盲测页内依次执行元素索引与归档分组评分（含指纹生成和二次重匹配）。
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
      // 非 `found` 用例（`absent` / `clarify`）不产出目标，故 `fingerprintOK` 应为 `null`。
      assert.equal(result.fingerprintOK === null, spec.status !== 'found')
      // 对包含 URL 范围要求的用例（如 `v3`），逐条校验归档正则的正反样本匹配结果。
      for (const [url, match] of spec.urlTests || [])
        assert.equal(new RegExp(archive.pattern).test(url), match)
    })
  }
  assert.deepEqual(external, [])

  // 额外校验冻结页人工点选标注：点击按钮内部 `<span>` 应向上归一标注外层 `<button>`，
  // 连续点击两次 `<a>` 应完成选中再取消，且不发生页面跳转。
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
