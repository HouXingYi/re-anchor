import assert = require('node:assert/strict')
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { BrowserWindow } from 'electron'
import { BrowserProfile } from '../browser/profile'
import { Page } from '../browser/browser'
import { startHandshake } from '../browser/handshake'
import { compilePolicies } from '../app/policies'
import { until } from '../shared/common'

export async function pageAccessTest(requireKernel: boolean) {
  let forbidden = 0,
    allowed = 0
  let childRequests = 0
  let finishResponse: (() => void) | undefined
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/secret')) forbidden++
    if (req.url === '/allowed') allowed++
    if (req.url === '/child') childRequests++
    if (req.url === '/late') {
      finishResponse = () => res.end('<title>late response</title>')
      return
    }
    if (req.url === '/redirect') return res.writeHead(302, { Location: '/secret' }).end()
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/html' })
    res.end(
      '<title>allowed</title><a href="/secret">click</a><form method="post" action="/secret"></form>',
    )
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const handshake = await startHandshake()
  const profile = new BrowserProfile('page-test')
  const win = new BrowserWindow({ show: false })
  try {
    await profile.open()
    const errors: string[] = []
    const page = new Page(profile, (event, body: any) => {
      if (event === 'service.error') errors.push(body.message)
    })
    win.contentView.addChildView(page.view)
    await page.bind(handshake.origin)
    const wc = page.wc
    const native = 'setPageAccessRules' in wc && 'matchPageAccessRule' in wc
    if (requireKernel) assert.ok(native, '当前 Electron 没有 Re:Anchor C++ 接口，原生验收失败')
    const apply = (enabled: boolean, pattern = '/secret') =>
      page.policies(
        compilePolicies({
          policies: [{ id: 'p', name: '测试', envId: 'test', enabled }],
          rules: [{ id: 'r', name: '禁止访问', policyId: 'p', pattern, blockPage: true }],
          targets: [],
        }),
      )
    const stop = async () => {
      await until(
        () =>
          (wc.getURL() === page.access.notice?.local &&
            wc.getURL().includes('/stop.html?ticket=') &&
            !wc.isLoadingMainFrame()) ||
          undefined,
      )
      assert.ok(page.access.notice)
      assert.equal(wc.getURL().includes('secret'), false)
      assert.equal(wc.getTitle(), '访问受限 · Re:Anchor')
      assert.equal(forbidden, 0)
      await assert.rejects(page.command('capture.pick'), /无法采集/)
    }
    await page.navigate(origin + '/initial')
    page.access.unavailable()
    await stop()
    assert.match(await wc.executeJavaScript('document.body.innerText'), /同步失败/)
    await page.navigate(origin + '/allowed')
    assert.equal(allowed, 0)
    apply(true)
    await page.navigate(origin + '/secret?token=private')
    await stop()
    assert.equal(page.access.notice?.url, origin + '/secret?token=private')
    if (!native) {
      assert.match(page.access.notice!.reason, /缺少.*定制内核/)
      assert.match(await wc.executeJavaScript('document.body.innerText'), /缺少.*定制内核/)
      assert.ok(errors.some((s) => s.includes('定制内核')))
      await page.navigate(origin + '/allowed')
      await until(() => page.access.notice?.url === origin + '/allowed' || undefined)
      assert.equal(allowed, 0)
      apply(false)
      await page.navigate(origin + '/allowed')
      assert.equal(allowed, 1)
      apply(true)
      await stop()
      console.log('严格模式通过：缺少定制内核时拒绝全部网页，停用策略后恢复')
      return
    }
    assert.match(page.access.notice!.reason, /禁止访问/)
    assert.equal(page.access.notice!.policyId, 'p')
    assert.equal(process.versions.electron, require('../../package.json').devDependencies.electron)
    if (process.env.RA_EXPECT_CHROMIUM)
      assert.equal(process.versions.chrome, process.env.RA_EXPECT_CHROMIUM)
    if (process.env.RA_EXPECT_ARCH) assert.equal(process.arch, process.env.RA_EXPECT_ARCH)
    console.log('Re:Anchor 内核', process.versions.electron, process.versions.chrome)
    apply(true, '[')
    await page.navigate(origin + '/allowed')
    await stop()
    assert.match(page.access.notice!.reason, /规则加载失败/)
    assert.equal(allowed, 0)
    apply(true)
    await page.navigate(origin + '/allowed')
    assert.equal(allowed, 1)
    assert.equal(Boolean(page.access.notice), false)
    await page.navigate(origin + '/redirect')
    await stop()
    page.access.go(-1)
    await until(
      () => (wc.getURL() === origin + '/allowed' && !wc.isLoadingMainFrame()) || undefined,
    )
    assert.equal(Boolean(page.access.notice), false)
    page.access.go(1)
    await stop()
    assert.equal(page.access.notice?.url, origin + '/secret')
    for (const code of [
      'document.querySelector("a").click()',
      'document.forms[0].submit()',
      'history.pushState(null,"","/secret")',
    ]) {
      await page.navigate(origin + '/allowed')
      await wc.executeJavaScript(code)
      await stop()
    }
    await page.navigate(origin + '/allowed')
    apply(true, '#restricted$')
    await wc.executeJavaScript("location.hash='restricted'")
    await stop()

    apply(true, '/child')
    await page.navigate(origin + '/allowed')
    await wc.executeJavaScript(
      "document.body.appendChild(document.createElement('iframe')).src='/child'",
    )
    await until(() => childRequests === 1 || undefined)
    const other = new Page(profile, () => {})
    win.contentView.addChildView(other.view)
    await other.bind(handshake.origin)
    await other.navigate(origin + '/child')
    assert.equal(childRequests, 2)
    assert.equal(other.access.notice, undefined)
    await page.navigate(origin + '/child')
    await stop()
    assert.equal(childRequests, 2)
    assert.equal(other.wc.getURL(), origin + '/child')
    other.close()

    await page.navigate(origin + '/allowed')
    const late = page.navigate(origin + '/late')
    await until(() => finishResponse)
    apply(true, '/late')
    finishResponse!()
    await late
    await stop()
    assert.equal(page.access.notice?.url, origin + '/late')

    await page.navigate(origin + '/allowed')
    apply(true, '/allowed')
    await stop()
    apply(false)
    await page.navigate(origin + '/secret')
    assert.equal(forbidden, 1)
    console.log(
      'C++ 导航验收通过：地址栏、302、点击、POST、SPA、历史、子框架、多标签隔离、响应中途启用、动态启停，拦截期禁用地址收到 0 个请求',
    )
  } finally {
    profile.close()
    win.destroy()
    handshake.close()
    server.close()
  }
}
