/**
 * @file 桌面宿主与内置扩展核心链路冒烟测试（Electron 主进程测试套件）。
 *
 * 【本文件职责】
 * 1. 提供受限的 CDP 鼠标点击模拟函数 `click()`（仅允许在 `--ra-smoke` 测试进程的 `http://127.0.0.1` 本地夹具页使用，支持跨源嵌套 iframe 与 `>>>` Shadow DOM 穿透）。
 * 2. 提供 `test()` 冒烟测试入口：端到端验证本地握手绑定、元素点选、预览匹配、DOM 冻结与截图、离线快照重定位、
 *    三种屏蔽模式（transparent/overlay/blur）及动态解除、具名新标签导航、双层跨源 iframe + 开放 Shadow DOM 嵌套采集。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（由 `pnpm --filter @re-anchor/desktop run smoke` 传入 `--ra-smoke` 触发）。
 * - 上游调用方：`main.ts`（冒烟模式分流）以及 `testing/workbench-test.ts`（复用 `click()` 模拟页面点击）。
 * - 下游依赖：`browser/browser.ts`、`browser/handshake.ts`、`browser/profile.ts`、`shared/common.ts`、`testing/test-fixtures.ts`。
 */
import { BrowserWindow } from 'electron'
import assert = require('node:assert/strict')
import { Page } from '../browser/browser'
import { startHandshake } from '../browser/handshake'
import { BrowserProfile, partition } from '../browser/profile'
import { Input, until, sleep } from '../shared/common'
import { startFixtures, baseline, runCases } from './test-fixtures'

/**
 * 校验页面处于独立冒烟测试进程且位于本机 `http://127.0.0.1` 夹具源站，防止测试输入注入误用于真实网页。
 * @param page 含 `wc` 属性的页面对象。
 * @returns 校验通过的本地夹具源站 `origin`。
 */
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

/**
 * 仅模拟用户在本地夹具页面上的真实指针点击：通过 CDP `Input.dispatchMouseEvent` 派发移动/按下/抬起序列。
 * 支持逐层累加 `depth` 层 iframe 偏移坐标，以及用 `>>>` 分隔穿透多层开放 Shadow DOM。
 *
 * @param page 含 `wc` 属性的页面对象。
 * @param selector 目标 CSS 选择器（支持 `>>>` 穿透 ShadowRoot）。
 * @param depth 目标所在的嵌套 iframe 深度，默认 0（顶层文档）。
 * @param clickCount 点击次数（1 单击 / 2 双击），默认 1。
 */
export async function click(page: Pick<Page, 'wc'>, selector: string, depth = 0, clickCount = 1) {
  fixtureOrigin(page)
  const cdp = page.wc.debugger
  if (!cdp.isAttached()) {
    cdp.attach()
    await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  }
  // 隐藏的 WebContentsView 可能收不到动画帧；每个文档仅等待首次布局完成，绝不用它等待业务操作成功。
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
    // 跨进程 iframe 独立于顶层文档绘制，需单独等待其首次布局。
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

/**
 * 发起一次元素点选并等待扩展回传 `capture.picked` 事件。
 * @param page 当前测试页面实例。
 * @param events 已记录的页面事件数组。
 * @param selector 要点击的目标选择器。
 * @param depth 嵌套 iframe 层数。
 * @returns `capture.picked` 事件载荷。
 */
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

/**
 * 运行核心浏览器宿主 + 扩展冒烟测试（不依赖后端业务服务）。
 * 覆盖点选、DOM 冻结与截图、离线重定位、三种遮罩屏蔽与解除、具名前台标签跟随、跨源嵌套 iframe 与 Shadow DOM。
 */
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
    // 依次验证透明、遮罩、模糊三种策略屏蔽能否阻止点击回调并上报 policy.status。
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
    // 清空策略后不刷新页面即恢复点击穿透。
    page.policies(() => [])
    await sleep(180)
    await click(page, selector)
    await until(async () => await query('document.body.dataset.callbacks'))
    console.log('三种策略屏蔽与不停页解除通过')
    // 验证具名新标签在当前视图安全跟随，以及双层跨源 iframe + 双层开放 Shadow DOM 采集重定位。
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
