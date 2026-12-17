/**
 * @file 自定义控件发现、指针按钮样式预算、主标题/计数按钮抗变定位与浮层触发器豁免测试。
 *
 * 上下游位置：
 * - 上游：由 `pnpm --filter @re-anchor/extension run test` 经 `node --test` 执行。
 * - 下游：打包 `src/discovery/discovery.ts`、`src/discovery/resolve-groups.ts` 与 `src/discovery/controls.ts`，
 *   验证 `pointerButton`、`popoverTrigger`、`isPageSurface` 与 `structuralControl` 在真实 DOM 下的边界与性能预算。
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

let browser, bundle
/** 打包控件发现与解析模块并启动无头 Chromium。 */
before(async () => {
  const result = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
      contents: `
        import { pageElements } from './discovery/discovery'
        import { resolveGroups } from './discovery/resolve-groups'
        import { isPageSurface } from './discovery/controls'
        window.surface = isPageSurface
        import { compile, createDOMAdapter } from '@re-anchor/matcher'
        const adapter = createDOMAdapter(document)
        const index = pageElements('12-34-56', el => !!el.closest('[data-blocked]'))
        window.list = () => index.discover('屏蔽标题、订阅与搜索按钮').elements
        window.resolve = (entry) => {
          const node = index.lookup(entry.id, true)
          if (!node) return
          const group = {name:entry.name, ids:[entry.id]}
          return resolveGroups([group], group.name, new Map([[entry.id, node]]), adapter).picks[0]?.fingerprint
        }
        window.match = fp => adapter.query(compile(fp), 'verify').targets.map(ref => adapter.resolve(ref)?.className)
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

/** 创建合成测试页，注入公共 `.tap` 指针样式与待测发现脚本。 */
async function setup(t, markup) {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.route('https://catalog.invalid/', (route) =>
    route.fulfill({
      contentType: 'text/html;charset=utf-8',
      body:
        '<!doctype html><style>.tap{cursor:pointer;display:inline-flex;width:130px;height:32px}</style>' +
        markup,
    }),
  )
  await page.goto('https://catalog.invalid/')
  await page.addScriptTag({ content: bundle })
  return page
}

test('主标题、数字徽标按钮与无文字的搜索按钮各自可选，换页或计数变化仍只匹配原位置', async (t) => {
  const page = await setup(
    t,
    `
    <form><input type="search"><div class="search-button tap"><svg><path d="M0 0L8 8"/></svg></div></form>
    <h1 class="page-title" title="开篇"><span title="开篇">开篇</span></h1>
    <div class="action-btn subscribe-btn tap"><span>订阅 </span><span>6881</span></div>
    <button>订阅通知</button>
  `,
  )
  const list = await page.evaluate(() => window.list())
  const heading = list.find((item) => item.role === 'heading')
  assert.equal(heading?.name, '开篇')
  assert.equal(list.filter((item) => item.name === '开篇').length, 1)
  const subscribe = list.find((item) => item.role === 'button' && item.name.startsWith('订阅 '))
  const search = list.find((item) => item.role === 'button' && item.name.includes('搜索'))
  assert.ok(subscribe && search)
  const result = await page.evaluate(
    (entries) => {
      const picks = entries.map(window.resolve)
      document.querySelector('h1').textContent = '终章'
      document.querySelector('h1').title = '终章'
      document.querySelector('.subscribe-btn span+span').textContent = '7012'
      document.body.insertAdjacentHTML('beforeend', '<div class="action-btn tap">订阅 6881</div>')
      return picks.map((fp) => fp && window.match(fp))
    },
    [heading, subscribe, search],
  )
  assert.deepEqual(result, [
    ['page-title'],
    ['action-btn subscribe-btn tap'],
    ['search-button tap'],
  ])
})

test('指针只代表控件外层，排除原生按钮内部、失效、不可见、敏感和已屏蔽区域', async (t) => {
  const page = await setup(
    t,
    `
    <div role="heading" aria-level="1">主标题</div>
    <div class="tap"><span>导出</span><i></i></div>
    <div class="tap"><button>本地</button></div>
    <a href="#"><span class="tap">目录</span></a>
    <div class="tap" style="display:none">隐藏</div>
    <div class="tap" style="pointer-events:none">装饰</div>
    <div class="tap" data-blocked>受限</div>
    <div class="tap" id="token">敏感</div>
    <div class="tap" inert>停用</div>
    <div class="action-btn">普通文本</div>
  `,
  )
  const list = await page.evaluate(() => window.list().filter((item) => !item.kind))
  assert.deepEqual(
    list.map((item) => item.name),
    ['主标题', '导出', '本地', '目录'],
  )
  const stale = await page.evaluate((item) => {
    document.querySelector('.tap').style.cursor = 'auto'
    return window.resolve(item)
  }, list[1])
  assert.equal(stale, undefined)
})

test('大页面只对有限节点检查样式，保留靠后的按钮和既有原生控件', async (t) => {
  const page = await setup(
    t,
    '<div class="shell"></div>'.repeat(9000) +
      `
    <div class="export-btn tap">导出</div>
    <button>继续</button>
  `,
  )
  const result = await page.evaluate(() => {
    let styleChecks = 0
    const read = window.getComputedStyle
    window.getComputedStyle = (...args) => {
      styleChecks++
      return read(...args)
    }
    const entries = window.list()
    return { styleChecks, names: entries.map((e) => e.name) }
  })
  assert.deepEqual(result.names, ['导出', '继续'])
  assert.ok(result.styleChecks < 3000)
})

test('显式标题的计数按钮保留原有校验，自定义按钮出现同结构副本就停止匹配', async (t) => {
  const page = await setup(
    t,
    `<div class="bookmark-btn tap" title="收藏"><span>126</span></div>
     <div class="rate-btn tap"><span>评分 99</span></div>`,
  )
  const result = await page.evaluate(() => {
    const list = window.list()
    const saved = window.resolve(list.find((entry) => entry.name === '收藏'))
    const rating = window.resolve(list.find((entry) => entry.name === '评分 99'))
    const bookmark = document.querySelector('.bookmark-btn')
    const button = document.querySelector('.rate-btn')
    bookmark.textContent = '342'
    const before = [window.match(saved), window.match(rating)]
    bookmark.title = '删除'
    button.after(button.cloneNode(true))
    return { before, after: [window.match(saved), window.match(rating)] }
  })
  assert.deepEqual(result.before, [['bookmark-btn tap'], ['rate-btn tap']])
  assert.deepEqual(result.after, [[], []])
})

test('浮层触发按钮可独立定位，不放开浮层本体、遮罩、过大的容器和多个控件的外层', async (t) => {
  const page = await setup(
    t,
    `
    <div class="kit-popover__reference forward-btn-outer tap" title="1877"><i></i><span>1877</span></div>
    <div class="kit-popover-trigger tap" tabindex="0">详情</div>
    <div class="kit-popover tap">内容</div>
    <div class="kit-popover__reference tap" popover>浮层</div>
    <div class="kit-popover__reference tap modal">对话框</div>
    <div class="kit-popover__reference tap" style="height:450px">大容器</div>
    <div class="kit-popover__reference tap"><button>确认</button><button>取消</button></div>
    <div class="kit-popover__reference" style="width:70px">容器</div>
  `,
  )
  const result = await page.evaluate(() => {
    const surfaces = [...document.querySelectorAll('body>div')].map(window.surface)
    const trigger = window
      .list()
      .find((entry) => entry.name.includes('1877') && entry.rect.width === 130)
    const fp = trigger && window.resolve(trigger)
    const button = document.querySelector('.forward-btn-outer')
    button.title = '2104'
    button.querySelector('span').textContent = '2104'
    return { surfaces, matched: fp && window.match(fp) }
  })
  assert.deepEqual(result.surfaces, [false, false, true, true, true, true, true, true])
  assert.deepEqual(result.matched, ['kit-popover__reference forward-btn-outer tap'])
})
