import assert from 'node:assert/strict'
import test from 'node:test'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const topOrigin = 'http://127.0.0.1:48111'
const frameOrigin = 'http://localhost:48112'
const deepOrigin = 'http://127.0.0.1:48113'
const row = (key) =>
  '<article class="item-row" data-item="' +
  key +
  '"><button data-op="edit" class="edit">编辑</button></article>'
const goods =
  '<section data-package="first">' +
  row('A') +
  row('B') +
  '<input type="password" value="private123"><a href="https://example.invalid/key" onclick="unused()">13888888888</a>' +
  '<script type="text/plain">private-script</script></section>'
const main =
  '<!doctype html><body><nav><button data-act="open">展开</button></nav><aside><button data-op="address">编辑</button></aside>' +
  '<main>' +
  goods +
  '</main><iframe title="fixture" src="' +
  frameOrigin +
  '/frame"></iframe>' +
  '<script>window.events = [];document.addEventListener("click",event=>{const el=event.target;' +
  'if(el.dataset.act)el.outerHTML=\'<button class="active" data-act="open">展开</button>\';' +
  'events.push(el.closest("[data-item]")?.dataset.item||el.dataset.op||el.dataset.act)})</script>'
const frame = '<!doctype html><body><iframe id="nest" src="' + deepOrigin + '/inner"></iframe>'
const deep =
  '<!doctype html><body><div id="panel"></div><script>' +
  'const inner=document.createElement("div"); inner.id="inner";panel.attachShadow({mode:"open"}).append(inner);' +
  'inner.attachShadow({mode:"open"}).innerHTML=' +
  JSON.stringify(goods.replace(/<script.*<\/script>/g, '')) +
  ';' +
  'window.total=0;document.addEventListener("click",()=>total++)</script>'

async function setup(t) {
  const path = resolve('dist')
  const context = await chromium.launchPersistentContext('', {
    headless: true,
    channel: 'chromium',
    args: ['--disable-extensions-except=' + path, '--load-extension=' + path],
  })
  t.after(() => context.close())
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 8000 }))
  const relay = await context.newPage()
  await relay.addInitScript(() => {
    window.messages = []
    // The test bridge exists only on the extension page; the target pages
    // receive no preload, injected API, network service or test-specific IPC.
    window.reAnchorRelay = {
      listen(fn) {
        window.command = fn
      },
      report(msg) {
        window.messages.push(msg)
      },
    }
  })
  await relay.goto('chrome-extension://' + new URL(worker.url()).host + '/relay.html')
  const pages = new Map([
    [topOrigin + '/', main],
    [frameOrigin + '/frame', frame],
    [deepOrigin + '/inner', deep],
  ])
  await context.route(/^http[s]?:/, (route) => {
    const body = pages.get(route.request().url())
    return body ? route.fulfill({ contentType: 'text/html;charset=utf-8', body }) : route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(3500)
  relay.setDefaultTimeout(3500)
  await page.goto(topOrigin + '/')
  await relay.waitForFunction(() => window.messages.filter((m) => m.kind === 'hello').length >= 3)
  const peers = await relay.evaluate(() => window.messages.filter((m) => m.kind === 'hello'))
  const top = peers.find((peer) => peer.frame === 0)
  assert.ok(top)
  let seq = 0
  async function request(method, payload = {}, destination = top) {
    const requestId = 'test-' + ++seq
    await relay.evaluate((command) => window.command(command), {
      ...destination,
      kind: 'command',
      requestId,
      method,
      payload,
    })
    await relay.waitForFunction(
      (id) => window.messages.some((m) => m.kind === 'result' && m.requestId === id),
      requestId,
    )
    return relay.evaluate(
      (id) => window.messages.find((m) => m.kind === 'result' && m.requestId === id),
      requestId,
    )
  }
  async function call(method, payload, destination) {
    const response = await request(method, payload, destination)
    assert.equal(response.ok, true, method + ' ' + response.error)
    return response.value
  }
  async function event(type, count = 1) {
    await relay.waitForFunction(
      ([type, count]) => window.messages.filter((m) => m.type === type).length >= count,
      [type, count],
    )
    return relay.evaluate(
      ([type, count]) => window.messages.filter((m) => m.type === type)[count - 1].payload,
      [type, count],
    )
  }
  return { page, peers, relay, top, call, request, event }
}

test('MV3 对真实事件拦截、采集、快照、动态屏蔽和一次性回放', async (t) => {
  const { page, call, request, event, top } = await setup(t)
  assert.equal(await page.evaluate(() => window.reAnchorRelay), undefined)
  assert.equal(
    (await request('capture.start', {}, { ...top, documentEpoch: 'expired' })).error,
    'STALE_DOCUMENT',
  )
  await call('capture.start')
  const nav = page.locator('nav button')
  await nav.click()
  const step = await event('capture.step')
  assert.equal(step.action, 'click')
  assert.equal(step.after[0].kind, 'active')
  assert.equal(step.risk, 'read')
  assert.equal((await call('replay.check', { assertion: step.after[0] })).passed, true)
  await call('capture.stop')
  await call('capture.pick')
  const first = page.locator('article button').first()
  await first.click()
  const picked = await event('capture.picked')
  assert.deepEqual(await page.evaluate(() => window.events), ['open'])
  assert.equal(picked.fingerprint.identity.expected, 'A')
  const fingerprint = picked.candidates[1].fingerprint
  assert.equal(picked.candidates.length, 6)
  for (const cardinality of ['one', 'onePerUnit']) {
    const candidates = picked.candidates.filter(
      (c) => c.fingerprint.target.cardinality === cardinality,
    )
    assert.equal(candidates.length, 3)
    assert.equal(new Set(candidates.map((c) => c.fingerprint.target.css[0])).size, 3)
    for (const candidate of candidates) {
      assert.deepEqual(
        candidate.fingerprint.identity,
        cardinality === 'one' ? picked.fingerprint.identity : undefined,
      )
      const matched = await call('matcher.preview', { fingerprint: candidate.fingerprint })
      assert.deepEqual(matched.items, cardinality === 'one' ? ['A'] : ['A', 'B'])
    }
  }
  const preview = await call('matcher.preview', { fingerprint })
  assert.deepEqual(preview.items, ['A', 'B'])
  assert.equal(preview.count, 2)
  assert.deepEqual(preview.labels, ['编辑', '编辑'])
  const snapshot = await call('capture.snapshot', { fingerprint })
  assert.equal(snapshot.truncated, false)
  assert.equal(snapshot.tree.tag, 'section')
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /private|example.invalid|13888888888|onclick|unused/,
  )
  await call('matcher.block', { fingerprint, enabled: true })
  await first.click()
  await event('matcher.blocked')
  await page.locator('aside button').click()
  await page.evaluate((html) => {
    const section = document.querySelector('section')
    section.insertAdjacentHTML('beforeend', html)
    // Immediately after an insertion, before MutationObserver delivery.
    section.lastElementChild.querySelector('button').click()
  }, row('C'))
  await event('matcher.stale')
  assert.equal((await event('matcher.changed', 2)).count, 3)
  assert.deepEqual(await page.evaluate(() => window.events), ['open', 'address'])
  await call('matcher.block', { enabled: false })
  const locate = () => call('replay.locate', { locator: picked.fingerprint })
  const stale = await locate()
  assert.ok(stale.token)
  await first.evaluate((el) => el.replaceWith(el.cloneNode(true)))
  assert.equal(
    (await request('replay.perform', { action: 'click', token: stale.token })).error,
    'STALE_ACTION',
  )
  const target = await locate()
  await call('replay.perform', { action: 'click', token: target.token })
  assert.equal(
    (await request('replay.perform', { action: 'click', token: target.token })).error,
    'STALE_ACTION',
  )
  assert.deepEqual(await page.evaluate(() => window.events), ['open', 'address', 'A'])
})

test('MV3 从顶层路由到两层跨源 frame 和两层 Open Shadow，拒绝错误来源', async (t) => {
  const { page, peers, call, request, event } = await setup(t)
  const peer = peers.find((peer) => peer.url.startsWith(deepOrigin))
  assert.ok(peer)
  const frame = page.frame({ url: deepOrigin + '/inner' })
  const button = frame.locator('article button').first()
  await call('capture.pick', {}, peer)
  await button.click()
  const picked = await event('capture.picked')
  const fingerprint = picked.candidates[1].fingerprint
  assert.deepEqual(
    fingerprint.scope.roots.map((h) => h.kind),
    ['frame', 'frame', 'openShadow', 'openShadow'],
  )
  assert.equal((await call('matcher.preview', { fingerprint })).count, 2)
  const changed = structuredClone(fingerprint)
  changed.scope.roots[0].origin = topOrigin
  assert.equal(
    (await request('matcher.preview', { fingerprint: changed })).error,
    'ROOT_UNAVAILABLE',
  )
  await call('matcher.block', { fingerprint, enabled: true })
  await button.click()
  assert.equal(await frame.evaluate(() => window.total), 0)
  await call('matcher.block', { enabled: false })
  const target = await call('replay.locate', { locator: picked.fingerprint })
  await call('replay.perform', { action: 'click', token: target.token })
  assert.equal(await frame.evaluate(() => window.total), 1)
  await frame.evaluate(redesign)
  const { candidates } = await call('matcher.propose', { fingerprint })
  assert.ok(candidates.length > 0)
  assert.deepEqual(candidates[0].fingerprint.scope, fingerprint.scope)
  assert.equal((await call('matcher.preview', { fingerprint: candidates[0].fingerprint })).count, 2)
})

function redesign() {
  const root =
    document.getElementById('panel')?.shadowRoot.querySelector('#inner').shadowRoot || document
  for (const row of root.querySelectorAll('article')) {
    row.className = 'sku-line'
    const button = row.querySelector('button')
    button.className = 'new-link'
    button.dataset.op = 'manage-item'
  }
}

test('改版只从旧证据发现候选，禁止越界、自证、歧义或替代对象', async (t) => {
  const { page, call, event } = await setup(t)
  await call('capture.pick')
  await page.locator('article button').first().click()
  const picked = await event('capture.picked')
  const group = picked.candidates[1].fingerprint
  group.target.exclude = [{ kind: 'ancestor', css: '.address' }]
  const single = picked.fingerprint
  const propose = async (fingerprint) => (await call('matcher.propose', { fingerprint })).candidates
  assert.deepEqual(await propose(group), [])
  await page.evaluate(redesign)
  for (const fingerprint of [group, single]) {
    assert.equal((await call('matcher.preview', { fingerprint })).decision, 'mismatch')
    const candidates = await propose(fingerprint)
    assert.ok(candidates.length >= 2 && candidates.length <= 6)
    for (const c of candidates) {
      const permitted = structuredClone(fingerprint)
      permitted.target.css = c.fingerprint.target.css
      permitted.target.signals = c.fingerprint.target.signals
      assert.deepEqual(c.fingerprint, permitted)
      assert.notDeepEqual(c.fingerprint.target.signals, fingerprint.target.signals)
      const evidence = await call('matcher.preview', { fingerprint: c.fingerprint })
      assert.equal(evidence.decision, 'matched')
      assert.deepEqual(evidence.items, fingerprint.identity ? ['A'] : ['A', 'B'])
    }
  }
  await page
    .locator('article')
    .first()
    .evaluate((row) => {
      const extra = row.querySelector('button').cloneNode(true)
      extra.className = 'other'
      row.append(extra)
    })
  assert.deepEqual(await propose(group), [])
  await page.locator('.other').evaluate((el) => el.remove())
  const first = page.locator('article button').first()
  await first.evaluate((el) => (el.dataset.op = 'delete-item'))
  assert.deepEqual(await propose(single), [])
  await first.evaluate((el) => (el.textContent = '删除'))
  assert.deepEqual(await propose(group), [])
  await page
    .locator('article')
    .first()
    .evaluate((el) => el.remove())
  assert.deepEqual(await propose(single), [])
})

test('显式登录挑战阻止预览、定位、校验与未消费的动作，忽略隐藏和改密表单', async (t) => {
  const { page, call, event, request } = await setup(t)
  await call('capture.pick')
  await page.locator('article button').first().click()
  const { fingerprint } = await event('capture.picked')
  const login =
    '<form id="auth"><input type="email" value="private@example.invalid">' +
    '<input type="password" autocomplete="current-password" value="private-credential"><button>登 录</button></form>'
  await page.evaluate(
    (html) => document.body.insertAdjacentHTML('afterbegin', html),
    '<div id="gate" hidden>' + login + '</div>',
  )
  const preview = () => call('matcher.preview', { fingerprint })
  assert.equal((await preview()).decision, 'matched')
  await page.evaluate(() => {
    document.getElementById('gate').hidden = false
    document.getElementById('auth').insertAdjacentHTML('afterbegin', '<h2>修改密码</h2>')
  })
  assert.equal((await preview()).decision, 'matched')
  await page.evaluate(() => {
    document.querySelector('#auth h2').remove()
    document.querySelector('#auth input[type=password]').autocomplete = 'new-password'
  })
  assert.equal((await preview()).decision, 'matched')
  await page.evaluate(() => {
    document.querySelector('#auth input[type=password]').autocomplete = 'current-password'
    document.getElementById('gate').style.opacity = '0'
  })
  const { token } = await call('replay.locate', { locator: fingerprint })
  assert.ok(token)
  await page.evaluate(() => (document.getElementById('gate').style.opacity = '1'))
  assert.equal((await request('replay.perform', { token, action: 'click' })).error, 'AUTH_EXPIRED')
  const redirected = structuredClone(fingerprint)
  redirected.scope.pathPrefix = '/former-page'
  for (const result of [
    await preview(),
    await call('replay.locate', { locator: fingerprint }),
    await call('matcher.preview', { fingerprint: redirected }),
  ]) {
    assert.equal(result.decision, 'unavailable')
    assert.equal(result.reasonCode, 'AUTH_EXPIRED')
    assert.equal(result.count, 0)
    assert.doesNotMatch(JSON.stringify(result), /private|credential|example.invalid/)
  }
  assert.deepEqual(await call('replay.check', { assertion: { kind: 'loaded' } }), {
    passed: false,
    reason: 'AUTH_EXPIRED',
  })
  assert.equal((await request('capture.snapshot', { fingerprint })).error, 'AUTH_EXPIRED')
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await page.evaluate(() => document.getElementById('gate').remove())
  assert.equal((await preview()).decision, 'matched')
})
