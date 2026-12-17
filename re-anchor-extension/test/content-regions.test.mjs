/**
 * @file 轮播图整区与同构带标题内容模块的发现及解析回归测试。
 *
 * 上下游位置：
 * - 上游：由 `pnpm --filter @re-anchor/extension run test` 经 `node --test` 执行。
 * - 下游：打包 `src/discovery/discovery.ts` 与 `src/discovery/resolve-groups.ts` 并在真实浏览器中验证：
 *   轮播切换不破坏整区定位、以及多块同结构榜单仅凭完整局部标题精确消歧且在标题重复时拒绝误配。
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

let browser, bundle
/** 打包元素发现与分组解析模块并启动无头 Chromium 实例。 */
before(async () => {
  const result = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
      contents: `
        import { compile, createDOMAdapter } from '@re-anchor/matcher'
        import { pageElements } from './discovery/discovery'
        import { resolveGroups } from './discovery/resolve-groups'
        const adapter = createDOMAdapter(document)
        window.index = pageElements('12-34-56', el => !!el.closest('[data-blocked]'))
        window.resolve = ({id,name}) => resolveGroups([{name,ids:[id]}], name,
          new Map([[id, window.index.lookup(id, true)]]), adapter).picks[0]?.fingerprint
        window.matches = fp => adapter.query(compile(fp),'verify').targets.map(ref=>adapter.resolve(ref).id)
      `,
    },
    platform: 'browser',
    bundle: true,
    write: false,
  })
  bundle = result.outputFiles[0].text
  browser = await chromium.launch()
})
after(() => browser?.close())

/** 打开隔离的合成测试页（拦截 `https://example.test/`）并注入待测脚本包。 */
async function fixture(t, markup) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  t.after(() => page.close())
  await page.route('https://example.test/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8">' + markup,
    }),
  )
  await page.goto('https://example.test/')
  await page.addScriptTag({ content: bundle })
  return page
}

test('轮播整区独立于当前图片、说明与切换控件，切图后仍可解析和命中', async (t) => {
  const page = await fixture(
    t,
    `
    <style>.hero-carousel, .track { width:480px; height:300px; overflow:hidden }
    .track { display:flex; transform:translateX(-480px) }
    .slide { flex:0 0 480px } .slide img { width:480px; height:240px }</style>
    <div id="hero-1" class="hero-carousel" aria-label="封面一">
      <div class="track"><a class="slide" href="/a"><img alt="图片一"></a><a class="slide" href="/b"><img alt="图片二"></a></div>
      <h2>封面一</h2><button>前一页</button><button>后一页</button>
    </div>
    <div class="carousel-slide"><a href="/other"><img alt="商品">商品</a></div>
    <div data-blocked class="other-carousel"><a href="/c"><img></a><button>切换</button></div>`,
  )
  const areas = await page.evaluate(() =>
    window.index
      .discover('屏蔽左边的轮播图')
      .elements.filter((e) => e.kind === 'region' && e.name === '轮播图'),
  )
  assert.equal(areas.length, 1)
  const result = await page.evaluate((area) => {
    const hero = document.getElementById('hero-1')
    const rotate = (name) => {
      hero.querySelector('h2').textContent = name
      hero.setAttribute('aria-label', name)
      hero.querySelector('.track').append(hero.querySelector('a'))
    }
    rotate('封面二')
    const fp = window.resolve(area)
    if (!fp) return
    rotate('封面三')
    return { fp, matches: window.matches(fp) }
  }, areas[0])
  assert.deepEqual(result?.matches, ['hero-1'])
  assert.doesNotMatch(JSON.stringify(result.fp), /封面[一二三]|图片[一二]/)
})

test('相同结构的内容模块按完整标题定位，标题和内容区保持在同一个候选内', async (t) => {
  const shelf = (label, id) => `<div class="shelf" id="${id}">
    <div class="header"><div class="title-box"><div class="title-left"><div class="label-title">${label}</div></div>
      <a href="/all">查看全部</a></div></div>
    <div class="tiles"><a href="/a"><span class="title">甲</span></a><span class="subtitle">商品说明</span><a href="/b">乙</a></div>
    </div>`
  const page = await fixture(
    t,
    `
    <style>.shelf{height:280px;width:1100px}.tiles{height:220px;display:flex;gap:24px}</style>
    ${shelf('本周畅销榜', 'rank-1')}${shelf('上周畅销榜', 'rank-2')}`,
  )
  const areas = await page.evaluate(() =>
    window.index.discover('屏蔽本周畅销榜').elements.filter((e) => e.kind === 'region'),
  )
  const block = areas.find((e) => e.name === '本周畅销榜')
  assert.equal(block?.rect.height, 280)
  const result = await page.evaluate((area) => {
    const fp = window.resolve(area)
    if (!fp) return
    const before = window.matches(fp)
    document.querySelector('.tiles a').textContent = '全新商品'
    document.body.append(document.querySelector('.shelf'))
    const after = window.matches(fp)
    document.querySelector('.label-title').textContent = '本周畅销榜'
    return { before, after, duplicate: window.matches(fp) }
  }, block)
  assert.deepEqual(result, { before: ['rank-1'], after: ['rank-1'], duplicate: [] })
})
