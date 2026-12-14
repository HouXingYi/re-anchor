import { BrowserWindow } from 'electron'
import assert = require('node:assert/strict')
import { Page } from './browser'
import { BrowserProfile, partition } from './profile'
import { Input, until } from './common'
import { startFixtures, baseline, runCases } from './lab'

function fixtureOrigin(page: Pick<Page, 'wc'>) {
  const url = new URL(page.wc.getURL())
  if (
    !process.argv.includes('--ra-smoke') ||
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1'
  ) {
    throw Error('测试输入仅允许在本地夹具的独立测试进程使用')
  }
  return url.origin
}

// Only the local test fixture uses debug input. The real replay goes through
// the extension, including fresh single-use grants and post-action checks.
export async function click(page: Pick<Page, 'wc'>, selector: string, depth = 0) {
  fixtureOrigin(page)
  const cdp = page.wc.debugger
  if (!cdp.isAttached()) {
    cdp.attach()
    await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  }
  // A hidden WebContentsView may not receive an animation frame. Wait for
  // first layout once per document, never for an operation's success.
  await page.wc.executeJavaScript(`window.fixturePaint ??= new Promise(done=>{
    setTimeout(()=>done(false),400)
    requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))
  })`)
  let frame = page.wc.mainFrame
  let x = 0,
    y = 0
  for (let i = 0; i < depth; i++) {
    const offset = (await frame.executeJavaScript(`(() => {
      const el = document.querySelector('iframe')
      const rect = el.getBoundingClientRect()
      return {x:rect.left+el.clientLeft,y:rect.top+el.clientTop}
    })()`)) as { x: number; y: number }
    x += offset.x
    y += offset.y
    frame = frame.frames[0]
    assert.equal(new URL(frame.url).hostname, '127.0.0.1')
  }
  const pt = (await frame.executeJavaScript(`(() => {
    let root=document,el
    for (const css of ${JSON.stringify(selector.split('>>>'))}) {
      el=root.querySelector(css)
      if(!el) throw Error('夹具缺失元素 '+css)
      root=el.shadowRoot
    }
    const r=el.getBoundingClientRect()
    return {x:Math.floor(r.x+r.width/2),y:Math.floor(r.y+r.height/2)}
  })()`)) as { x: number; y: number }
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await cdp.sendCommand('Input.dispatchMouseEvent', {
      type,
      x: x + pt.x,
      y: y + pt.y,
      button: 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      clickCount: 1,
    })
  }
}

export async function recordPath(page: Page, events: Input[]): Promise<Input[]> {
  await page.navigate(fixtureOrigin(page) + '/')
  const start = events.length
  const steps = () =>
    events
      .slice(start)
      .filter((e) => e.type === 'capture.step')
      .map((e) => e.payload)
  const actions = ['pending', 'store', 'page2', 'more', 'details', 'package', 'expand']
  await page.command('capture.start')
  try {
    for (const [index, action] of actions.entries()) {
      const selector =
        '[data-act="' + action + '"]' + (action === 'more' ? '[data-order-id$="1042"]' : '')
      await click(page, selector)
      const step = await until(() => steps()[index], 3500, '未收到步骤 ' + action)
      assert.equal(step.action, 'click')
      assert.equal(step.after.length, 1)
      assert.notEqual(step.after[0].kind, 'loaded', '需要具体步骤断言 ' + action)
      assert.equal((await page.command('replay.check', { assertion: step.after[0] })).passed, true)
    }
  } finally {
    await page.command('capture.stop')
  }
  assert.equal(steps().length, 7)
  assert.equal(steps()[3].locator.identity.expected, 'SO-20261128-1042')
  return steps()
}

export async function test() {
  const site = await startFixtures(0)
  const profile = new BrowserProfile('smoke')
  const win = new BrowserWindow({ show: false, width: 1250, height: 1100 })
  try {
    await profile.open()
    const local = partition('smoke')
    const secondary = partition('other')
    await local.cookies.set({
      url: site.origin,
      name: 'store',
      value: 'north',
      expirationDate: Date.now() / 1000 + 3600,
    })
    await secondary.cookies.set({
      url: site.origin,
      name: 'store',
      value: 'south',
      expirationDate: Date.now() / 1000 + 3600,
    })
    assert.equal((await local.cookies.get({ url: site.origin, name: 'store' }))[0].value, 'north')
    assert.equal(
      (await secondary.cookies.get({ url: site.origin, name: 'store' }))[0].value,
      'south',
    )
    await secondary.clearStorageData()
    assert.equal((await local.cookies.get({ name: 'store' })).length, 1)
    assert.equal((await secondary.cookies.get({ name: 'store' })).length, 0)
    console.log('同站点两环境的合成 Cookie 互不影响，单独清除通过')
    const events: Input[] = []
    const page = new Page(profile, false, (type, payload) => events.push({ type, payload }))
    win.contentView.addChildView(page.view)
    page.view.setBounds({ x: 0, y: 0, width: 1170, height: 1050 })
    await page.bind(site.origin)
    const steps = await recordPath(page, events)
    await page.navigate(site.origin + '/?case=reorder')
    for (const step of steps) {
      const { token, decision } = await page.command('replay.locate', { locator: step.locator })
      assert.equal(decision, 'matched', step.intent)
      await page.command('replay.perform', { token, action: step.action, value: step.value })
      for (const assertion of step.after) {
        assert.equal((await page.command('replay.check', { assertion })).passed, true, step.intent)
      }
    }
    console.log('录制七步、换序后回放与动作后断言通过')
    const fingerprint = baseline(site.origin, 'baseline')
    const preview = await page.command('matcher.preview', { fingerprint })
    assert.equal(preview.count, 3)
    await page.command('capture.start')
    await page.command('capture.pick')
    await click(page, '.item-edit')
    const pick = await until(
      () => events.find((e) => e.type === 'capture.picked')?.payload,
      3500,
      '缺少点选结果',
    )
    assert.ok(pick.candidates.length >= 2)
    assert.equal(pick.fingerprint.identity.expected, 'PO-110')
    assert.equal(await page.wc.executeJavaScript('document.body.dataset.callbacks'), undefined)
    await page.command('capture.stop')
    const snapshot = await page.command('capture.snapshot', { fingerprint })
    const check = await runCases(site.origin, { fingerprint, snapshot })
    assert.ok(!Array.isArray(check))
    assert.equal(check.actual.length, 3)
    await page.command('matcher.block', { enabled: true, fingerprint })
    await click(page, '.item-edit')
    await click(page, '.address-card button')
    assert.equal(await page.wc.executeJavaScript('document.body.dataset.callbacks'), '["address"]')
    await page.command('matcher.block', { enabled: false })
    console.log('预览、采集、静态样本、拦截验证通过')

    await page.navigate(site.origin + '/frame')
    await until(
      () =>
        [...profile.routes.values()].filter((r) => r.tab === page.tab).length === 3
          ? true
          : undefined,
      6000,
      '子文档未连接',
    )
    const begin = events.length
    await page.command('capture.pick')
    const deepButton = '#goods>>>.inner>>>.item-edit'
    await click(page, deepButton, 2)
    const nested = await until(
      () => events.slice(begin).find((e) => e.type === 'capture.picked')?.payload,
      3500,
      '嵌套点选没有结果',
    )
    const group = nested.candidates[1].fingerprint
    assert.deepEqual(
      group.scope.roots.map((hop: Input) => hop.kind),
      ['frame', 'frame', 'openShadow', 'openShadow'],
    )
    assert.equal((await page.command('matcher.preview', { fingerprint: group })).count, 3)
    await page.command('matcher.block', { enabled: true, fingerprint: group })
    await click(page, deepButton, 2)
    await until(
      () => events.slice(begin).find((e) => e.type === 'matcher.blocked'),
      3500,
      '未拦截嵌套页面',
    )
    await page.command('matcher.block', { enabled: false })
    const nestedLocator = await page.command('replay.locate', { locator: nested.fingerprint })
    await page.command('replay.perform', { token: nestedLocator.token, action: 'click' })
    assert.equal(
      await page.wc.mainFrame.frames[0].frames[0].executeJavaScript(
        'document.body.dataset.callbacks',
      ),
      '["CB-201"]',
    )
    console.log('双层跨源框架与双层开放组件的点选、预览、屏蔽、解除与受控动作通过')
  } finally {
    profile.close()
    win.destroy()
    site.close()
  }
}
