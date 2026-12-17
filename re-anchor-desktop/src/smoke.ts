import { BrowserWindow } from 'electron'
import assert = require('node:assert/strict')
import { Page } from './browser'
import { startHandshake } from './handshake'
import { BrowserProfile, partition } from './profile'
import { Input, until, sleep } from './common'
import { startFixtures, baseline, runCases } from './test-fixtures'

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

// 仅模拟用户在本地夹具上的输入。
export async function click(page: Pick<Page, 'wc'>, selector: string, depth = 0, clickCount = 1) {
  fixtureOrigin(page)
  const cdp = page.wc.debugger
  if (!cdp.isAttached()) {
    cdp.attach()
    await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  }
  // A hidden WebContentsView may not receive an animation frame. Wait for
  // first layout once per document, never for an operation's success.
  const firstPaint = `window.fixturePaint ??= new Promise(done=>{
    setTimeout(()=>done(false),400)
    requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))
  })`
  let frame = page.wc.mainFrame
  await frame.executeJavaScript(firstPaint)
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
    assert.ok(['127.0.0.1', 'localhost'].includes(new URL(frame.url).hostname))
    // Cross-process frames paint independently of the top document.
    await frame.executeJavaScript(firstPaint)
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
      clickCount,
    })
  }
}

async function pick(page: Page, events: Input[], selector: string, depth = 0) {
  const index = events.length
  await page.command('capture.pick')
  await click(page, selector, depth)
  const event = await until(() =>
    events.slice(index).find((e) => e.type === 'capture.picked' || e.type === 'capture.error'),
  )
  assert.equal(event.type, 'capture.picked', JSON.stringify(event.payload))
  return event.payload
}

export async function test() {
  const site = await startFixtures(0)
  const handshake = await startHandshake()
  const profile = new BrowserProfile('smoke')
  const win = new BrowserWindow({ show: false, width: 1250, height: 1100 })
  const events: Input[] = []
  try {
    await profile.open()
    const page = new Page(profile, (type, payload) => events.push({ type, payload }))
    win.contentView.addChildView(page.view)
    page.view.setBounds({ x: 0, y: 0, width: 1170, height: 1050 })
    await page.bind(handshake.origin)
    const origin = site.origin
    const url = origin + '/orders?ready=1#loaded'
    const query = (script: string) => page.wc.executeJavaScript(script)
    await page.navigate(url)
    const selector = '[data-item] .item-edit'
    const picked = await pick(page, events, selector)
    const fp = picked.fingerprint
    const match = await page.command('matcher.preview', { fingerprint: fp })
    assert.equal(match.decision, 'matched')
    const snapshot = await page.command('capture.snapshot', { fingerprint: fp })
    assert.equal(snapshot.expected.length, match.count)
    assert.ok(snapshot.viewport?.startsWith('data:image/jpeg;base64,'))
    assert.ok(snapshot.crop?.startsWith('data:image/jpeg;base64,'))
    assert.ok(!snapshot.html.includes('<script'))
    const sample = await runCases(origin, { snapshot, fingerprint: fp })
    assert.equal(sample.passed, true, JSON.stringify(sample).slice(0, 450))
    await page.command('matcher.clear')
    console.log('点选、DOM 冻结、截图、快照重定位通过', sample.actual)
    for (const mask of ['transparent', 'overlay', 'blur'] as const) {
      const start = events.length
      page.policies(() => [
        {
          id: 'edit',
          enabled: true,
          ruleId: 'a',
          pattern: '.*',
          name: '编辑',
          mask,
          url,
          revision: 1,
          fingerprint: fp,
        },
      ])
      await sleep(250)
      await click(page, selector)
      await sleep(70)
      assert.equal(await query('document.body.dataset.callbacks'), undefined, mask)
      if (mask === 'transparent')
        assert.ok(
          events
            .slice(start)
            .some((e) => e.type === 'policy.status' && e.payload.ids.includes('edit')),
        )
    }
    page.policies(() => [])
    await sleep(180)
    await click(page, selector)
    await until(async () => await query('document.body.dataset.callbacks'))
    console.log('三种策略屏蔽与不停页解除通过')
    await page.navigate(origin + '/navigation')
    await click(page, '#named')
    await until(() => page.wc.getURL().includes('/orders?ready=1') || undefined)
    await until(() => !page.wc.isLoading() || undefined)
    await page.navigate(origin + '/site-frame')
    await sleep(350)
    const nested = await pick(page, events, '#goods>>>.inner>>>' + selector, 2)
    assert.equal(nested.fingerprint.scope.roots.filter((r: Input) => r.kind === 'frame').length, 2)
    assert.equal(
      nested.fingerprint.scope.roots.filter((r: Input) => r.kind === 'openShadow').length,
      2,
    )
    const preview = await page.command('matcher.preview', { fingerprint: nested.fingerprint })
    assert.equal(preview.decision, 'matched')
    const frozen = await page.command('capture.snapshot', { fingerprint: nested.fingerprint })
    const offline = await runCases(origin, { snapshot: frozen, fingerprint: nested.fingerprint })
    assert.ok(offline.passed, JSON.stringify(offline).slice(0, 450))
    console.log('具名新标签、嵌套跨源 iframe 与开放组件通过')
    const baselineReport = await runCases(origin, {
      fixture: 'baseline',
      fingerprint: baseline(origin, 'baseline'),
    })
    assert.ok(baselineReport.passed)
  } finally {
    profile.close()
    win.destroy()
    handshake.close()
    site.close()
  }
}
