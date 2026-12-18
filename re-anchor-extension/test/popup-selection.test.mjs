/**
 * @file 悬浮面板点选、F8 快捷捕获、收起后离线核验与重建复验测试。
 *
 * 上下游位置：
 * - 上游：由 `pnpm --filter @re-anchor/extension run test` 经 `node --test` 执行。
 * - 下游：打包 `src/picker/picker.ts` 并在真实浏览器中模拟长滚动浮层、悬停触发、收起/重建、
 *   角标数字变动、临时预览与长期屏蔽隔离以及受保护（含密码框）浮层拒绝降级等关键边界。
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

let browser, bundle
/** 打包点选状态机（显式区分长期屏蔽 `policyBlocked` 与临时预览 `blocked`）并启动 Chromium。 */
before(async () => {
  const result = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
      contents: `
        import {createDOMAdapter} from '@re-anchor/matcher'
        import {picker} from './picker/picker'
        const events = []
        const policyBlocked = el => !!el.closest('[data-mask]')
        const blocked = el => !!el.closest('[data-preview]') || policyBlocked(el)
        const selection = picker('1-2-3', (type,payload) => events.push({type,payload}),
          () => ({ origin: location.origin, pathPrefix: '/', roots: [] }),
          (el,popup) => window.hovered = el && [el.id,popup],
          createDOMAdapter(document), blocked, policyBlocked)
        for(const type of ['click','keydown']) addEventListener(type, event =>
          selection.handle(event,event.composedPath()[0]),true)
        Object.assign(window,{
          selection,
          start: () => { events.length = 0; selection.pick() },
          result: () => events.find(event => ['capture.picked','capture.error'].includes(event.type)),
          proof: () => selection.attested(window.result().payload.evidenceId),
        })
      `,
    },
    bundle: true,
    platform: 'browser',
    write: false,
  })
  bundle = result.outputFiles[0].text
  browser = await chromium.launch()
})
after(() => browser?.close())

/**
 * 构建包含悬停展开长滚动面板（外框 366×490px、内列表高 2487px）的测试页，并自动悬停入口展开浮层。
 *
 * @param t 测试上下文
 * @param entrance 自定义触发入口 HTML（默认带 `aria-controls="feed"` 按钮，也可传入无 `role` 的 `<span>`）
 */
async function open(t, entrance = '<button id="opener" aria-controls="feed">记录</button>') {
  const page = await browser.newPage({ viewport: { width: 1180, height: 760 } })
  t.after(() => page.close())
  const markup = `<!doctype html>
    <style>
      body{margin:0} .holder{display:inline-block;position:relative}
      #opener{display:block;height:26px}
      .flyout{position:absolute;width:366px;top:26px;height:490px;overflow:auto;display:none}
      .holder:hover .flyout{display:block}
      .menu-list{height:2487px;width:366px}
      a{display:block;width:80px;height:24px}
    </style>
    <div class="holder">${entrance}
      <div id="feed" class="flyout"><div class="menu-list">
        <a id="first" href="/first">第一项</a>
        <a id="chosen" href="/chosen">第二项</a>
        ${Array.from({ length: 90 }, (_, i) => '<a href="/entry' + i + '">其他</a>').join('')}
      </div></div>
    </div>`
  await page.route('**/*', (route) =>
    route.request().url() === 'https://local.test/'
      ? route.fulfill({ contentType: 'text/html;charset=utf-8', body: markup })
      : route.abort(),
  )
  await page.goto('https://local.test/')
  await page.addScriptTag({ content: bundle })
  await page.evaluate(() => window.start())
  await page.locator('#opener').hover()
  return page
}

test('长滚动面板的触发点、内部空白、F8 都指向外壳，收起后仍可确认', async (t) => {
  const page = await open(t, '<span id="opener">记录</span>')
  await page.keyboard.press('F8')
  const first = await page.evaluate(() => window.result().payload)
  assert.equal(first.fingerprint.target.popup.relation, 'container')
  assert.equal(first.fingerprint.region.css, '#feed')
  await page.evaluate(() => {
    window.start()
    document.querySelector('#feed').scrollTop = 910
  })
  await page.mouse.move(182, 60)
  assert.deepEqual(await page.evaluate(() => window.hovered), ['feed', true])
  await page.mouse.click(182, 60)
  const capture = await page.evaluate(() => window.proof())
  assert.deepEqual(capture.pick.fingerprint, first.fingerprint)
  assert.deepEqual(capture.selection.rect, { x: 0, y: 26, width: 366, height: 490 })
  assert.equal(capture.snapshot.rect.height, 490)
  assert.equal(capture.pick.layers.length, 2)
  assert.match(capture.pick.layers[1].name, /触发控件/)
  await page.mouse.move(800, 550)
  assert.equal(await page.evaluate(() => window.proof().visible), false)
  const trigger = await page.evaluate((id) => window.selection.layer(id), capture.pick.layers[1].id)
  assert.equal(trigger.fingerprint.target.popup, undefined)
  assert.deepEqual(trigger.fingerprint.target.css, ['#opener'])
})

test('同一触发点下重建面板需唯一复验，链接换址、重复面板和触发点替换均被拒绝', async (t) => {
  const page = await open(t)
  await page.locator('#chosen').click()
  const target = await page.evaluate(() => window.proof())
  assert.equal(target.selection.name, '第二项')
  await page.mouse.move(800, 550)
  await page.evaluate(() => {
    const feed = document.querySelector('#feed')
    window.copy = feed.cloneNode(true)
    feed.remove()
  })
  assert.equal(await page.evaluate(() => window.proof().visible), false)
  await page.locator('#opener').evaluate((el) => (el.textContent = '记录 16'))
  assert.equal(await page.evaluate(() => window.proof().visible), false)
  await page.locator('#opener').evaluate((el) => (el.textContent = '其他入口 16'))
  await assert.rejects(
    page.evaluate(() => window.proof()),
    /STALE_ELEMENT/,
  )
  await page.locator('#opener').evaluate((el) => (el.textContent = '记录99+'))
  await page.evaluate(() => document.querySelector('.holder').append(window.copy))
  await page.locator('#opener').hover()
  const reopened = await page.evaluate(() => window.proof())
  assert.equal(reopened.visible, true)
  assert.notDeepEqual(reopened.report.targets, target.report.targets)
  assert.deepEqual(reopened.snapshot, target.snapshot)
  await page.evaluate(() => document.querySelector('#chosen').setAttribute('href', '/changed'))
  await assert.rejects(
    page.evaluate(() => window.proof()),
    /STALE_ELEMENT/,
  )
  await page.evaluate(() => {
    document.querySelector('#chosen').setAttribute('href', '/chosen')
    window.copy.after(window.copy.cloneNode(true))
  })
  await assert.rejects(
    page.evaluate(() => window.proof()),
    /STALE_ELEMENT/,
  )
  await page.evaluate(() => {
    window.copy.nextElementSibling.remove()
    const trigger = document.querySelector('#opener')
    trigger.replaceWith(trigger.cloneNode(true))
  })
  await assert.rejects(
    page.evaluate(() => window.proof()),
    /STALE_ELEMENT/,
  )
})

test('独立的面板内控件允许选取，已有屏蔽阻止扩大范围，临时预览不污染验证', async (t) => {
  const page = await open(t)
  await page.locator('#first').evaluate((el) => el.setAttribute('data-mask', ''))
  await page.locator('#chosen').click()
  const target = await page.evaluate(() => window.proof())
  assert.equal(target.selection.name, '第二项')
  assert.equal(target.alternatives, undefined)
  assert.equal(target.pick.layers.length, 2)
  await page.locator('#chosen').evaluate((el) => el.setAttribute('data-preview', ''))
  assert.equal(await page.evaluate(() => window.proof().visible), true)
  await page.evaluate(() => window.start())
  await page.mouse.move(182, 60)
  await page.keyboard.press('F8')
  assert.deepEqual(await page.evaluate(() => window.result()), {
    type: 'capture.error',
    payload: { reason: 'OBSCURED_TARGET' },
  })
  await page.evaluate(() => {
    document.querySelector('#first').removeAttribute('data-mask')
    document.querySelector('#chosen').removeAttribute('data-preview')
    window.start()
  })
  await page.keyboard.press('F8')
  assert.equal(await page.evaluate(() => window.proof().selection.kind), 'region')
  await page.locator('#first').evaluate((el) => el.setAttribute('data-mask', ''))
  await assert.rejects(
    page.evaluate(() => window.proof()),
    /STALE_ELEMENT/,
  )
})

test('已屏蔽的入口只用于定位独立面板，不能采集入口或已屏蔽的面板', async (t) => {
  const page = await open(t)
  await page.locator('#opener').evaluate((el) => el.setAttribute('data-mask', ''))
  await page.mouse.click(182, 60)
  const selected = await page.evaluate(() => window.proof())
  assert.equal(selected.pick.fingerprint.region.css, '#feed')
  assert.equal(selected.pick.fingerprint.target.popup.triggerCss, '#opener')
  assert.ok(selected.pick.layers.every(({ name }) => !name.includes('触发控件')))
  await page.mouse.move(800, 550)
  assert.equal(await page.evaluate(() => window.proof().visible), false)

  await page.locator('.holder').evaluate((el) => el.setAttribute('data-mask', ''))
  await assert.rejects(
    page.evaluate(() => window.proof()),
    /STALE_ELEMENT/,
  )
  await page.locator('.holder').evaluate((el) => el.removeAttribute('data-mask'))

  await page.evaluate(() => window.start())
  await page.locator('#opener').click()
  assert.equal(await page.evaluate(() => window.result().payload.reason), 'OBSCURED_TARGET')

  await page.evaluate(() => window.start())
  await page.keyboard.press('F8')
  assert.deepEqual(
    await page.evaluate(() => window.proof().pick.fingerprint),
    selected.pick.fingerprint,
  )
  await page.locator('#feed').evaluate((el) => el.setAttribute('data-mask', ''))
  await assert.rejects(
    page.evaluate(() => window.proof()),
    /STALE_ELEMENT/,
  )
})

test('没有可核验的弹层时 F8 明确失败，受保护的面板不能降级为普通导航', async (t) => {
  const page = await open(t)
  await page.mouse.move(800, 550)
  await page.keyboard.press('F8')
  assert.deepEqual(await page.evaluate(() => window.result()), {
    type: 'capture.error',
    payload: { reason: 'POPUP_UNVERIFIED' },
  })
  await page.evaluate(() => {
    document.querySelector('#feed').insertAdjacentHTML('beforeend', '<input type="password">')
    window.start()
  })
  await page.locator('#opener').hover()
  await page.mouse.click(182, 60)
  assert.deepEqual(await page.evaluate(() => window.result()), {
    type: 'capture.error',
    payload: { reason: 'POPUP_UNVERIFIED' },
  })
})

test('固定顶部导航栏内的搜索输入框不会误报 POPUP_UNVERIFIED，可正常点选并唯一命中', async (t) => {
  const page = await browser.newPage({ viewport: { width: 1180, height: 760 } })
  t.after(() => page.close())
  const markup = `<!doctype html>
    <style>
      body{margin:0}
      .bili-header{position:fixed;top:0;left:0;width:100%;height:64px;display:flex;align-items:center;gap:16px;background:#fff;z-index:100}
      .search-box{position:relative;width:360px;height:40px}
      .nav-search-input{width:100%;height:36px;box-sizing:border-box}
      .search-panel{position:absolute;top:40px;left:0;width:360px;height:140px;display:none}
    </style>
    <header class="bili-header">
      <div class="v-popover-wrap"><a href="/live">直播</a></div>
      <div class="search-box">
        <form id="nav-searchform">
          <input class="nav-search-input" type="text" placeholder="搜索视频" autocomplete="off" />
        </form>
        <div class="search-panel"><a href="/hot">热搜</a></div>
      </div>
    </header>`
  await page.route('**/*', (route) =>
    route.request().url() === 'https://local.test/'
      ? route.fulfill({ contentType: 'text/html;charset=utf-8', body: markup })
      : route.abort(),
  )
  await page.goto('https://local.test/')
  await page.addScriptTag({ content: bundle })
  await page.evaluate(() => window.start())
  await page.locator('.nav-search-input').click()
  const res = await page.evaluate(() => window.result())
  assert.equal(res?.type, 'capture.picked')
  assert.equal(res.payload.candidates[0]?.count, 1)
})

test('AntD 风格复合 combobox（含 new-password）和 Portal 虚拟下拉菜单均能正常采集与核验', async (t) => {
  const page = await browser.newPage({ viewport: { width: 1180, height: 760 } })
  t.after(() => page.close())
  const markup = `<!doctype html>
    <style>
      body{margin:0;padding:20px}
      .ant-select{position:relative;display:inline-flex;align-items:center;width:160px;height:32px;border:1px solid #ccc;padding:0 8px}
      .ant-select-content{flex:1;position:relative;height:24px;display:flex;align-items:center}
      .ant-select-input{width:100%;height:22px;border:0;outline:none;background:transparent}
      .ant-select-suffix{width:12px;height:12px;display:flex;align-items:center;justify-content:center}
      .ant-select-dropdown{position:absolute;left:20px;top:60px;width:220px;height:100px;background:#fff;border:1px solid #ddd}
      .ant-select-item-option{height:32px;line-height:32px;padding:0 12px}
    </style>
    <section id="components-select-demo-search">
      <div class="ant-select css-13xtzji">
        <div class="ant-select-content" title="Lucy">
          <input id="_r_93_" class="ant-select-input" role="combobox" type="text" autocomplete="new-password" aria-controls="_r_93__list" />
        </div>
        <div class="ant-select-suffix">
          <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 4l4 4 4-4"></path></svg>
        </div>
      </div>
    </section>
    <div>
      <div class="ant-select-dropdown css-13xtzji">
        <div>
          <div role="listbox" id="_r_93__list" style="height:0;width:0;overflow:hidden">
            <div role="option" aria-label="aojunhao123">aojunhao123</div>
            <div role="option" aria-label="jack">jack</div>
          </div>
          <div class="rc-virtual-list">
            <div class="ant-select-item ant-select-item-option" title="aojunhao123">
              <div class="ant-select-item-option-content">aojunhao123</div>
            </div>
            <div class="ant-select-item ant-select-item-option" title="jack">
              <div class="ant-select-item-option-content">jack</div>
            </div>
          </div>
        </div>
      </div>
    </div>`
  await page.route('**/*', (route) =>
    route.request().url() === 'https://local.test/'
      ? route.fulfill({ contentType: 'text/html;charset=utf-8', body: markup })
      : route.abort(),
  )
  await page.goto('https://local.test/')
  await page.addScriptTag({ content: bundle })

  // 1) 点选内部带 autocomplete="new-password" 的 combobox 输入框：不触发敏感拦截且归并到整组下拉框
  await page.evaluate(() => window.start())
  await page.locator('#_r_93_').click()
  const inputPick = await page.evaluate(() => window.result())
  assert.equal(inputPick?.type, 'capture.picked')
  assert.equal(inputPick.payload.candidates[0]?.count, 1)

  // 2) 点选右侧 12×12 下拉箭头：同样归并到整组下拉框，不停留在 12×12 图标包装上
  await page.evaluate(() => window.start())
  await page.locator('.ant-select-suffix svg').click()
  const arrowPick = await page.evaluate(() => window.result())
  assert.equal(arrowPick?.type, 'capture.picked')
  assert.deepEqual(arrowPick.payload.fingerprint, inputPick.payload.fingerprint)

  // 3) 点选 Portal 虚拟列表下拉菜单里的选项：正常识别为浮层内可核验控件并产出离线证据
  await page.evaluate(() => window.start())
  await page.locator('.ant-select-item-option-content').first().click()
  const optionPick = await page.evaluate(() => window.result())
  assert.equal(optionPick?.type, 'capture.picked')
  assert.ok(optionPick.payload.evidenceId)
  const proof = await page.evaluate(() => window.proof())
  assert.equal(proof.pick.fingerprint.target.popup.relation, 'idref')
  assert.equal(proof.pick.fingerprint.intent, 'aojunhao123')
})
