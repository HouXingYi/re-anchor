import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

let browser, bundle
before(async () => {
  const result = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
      contents: `
        import {createDOMAdapter} from '@re-anchor/matcher'
        import {picker} from './picker'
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
