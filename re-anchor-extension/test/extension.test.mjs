/**
 * @file Chrome MV3 扩展全链路集成测试（加载真实 `dist/` 打包产物在 Chromium 中端到端运行）。
 *
 * 上下游位置：
 * - 上游：由 `pnpm --filter @re-anchor/extension run test` 在完成 `build.mjs` 打包后执行。
 * - 下游：直接加载 `dist/` 内的 `manifest.json`、`relay.html`、`relay.js`、`worker.js`、`content.js`，
 *   通过受信任中继页模拟宿主下发全部控制命令，覆盖悬浮面板、媒体卡片、榜单模块、跨两层跨源 iframe
 *   与两层 Open Shadow 路由、登录门禁、长期策略父子与强度仲裁（遮罩 > 模糊 > 透明）、SPA 跳转与前 N 项核验。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

/** 三级跨源合成测试地址：顶层页面、第一层跨源 iframe 与第二层嵌套跨源 iframe。 */
const topOrigin = 'http://127.0.0.1:48111'
const frameOrigin = 'http://localhost:48112'
const deepOrigin = 'http://127.0.0.1:48113'

/** 生成带稳定业务行键 `data-item` 与操作属性 `data-op="edit"` 的测试商品行。 */
const row = (key) =>
  '<article class="item-row" data-item="' +
  key +
  '"><button data-op="edit" class="edit">编辑</button></article>'

/** 包含业务行、密码框、手机号链接（含内联 `onclick`）与私密脚本的典型业务区块夹具，用于验证采集与快照脱敏边界。 */
const goods =
  '<section data-package="first">' +
  row('A') +
  row('B') +
  '<input type="password" value="private123"><a href="https://example.invalid/key" onclick="unused()">13888888888</a>' +
  '<script type="text/plain">private-script</script></section>'

/** 顶层测试页 HTML，内嵌跨源 iframe 及点击记录脚本。 */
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

/** 中间层跨源 iframe HTML，继续嵌套最内层跨源 iframe。 */
const frame = '<!doctype html><body><iframe id="nest" src="' + deepOrigin + '/inner"></iframe>'

/** 最内层跨源 iframe HTML，内部再构造两层嵌套的 Open Shadow DOM 承载业务区块。 */
const deep =
  '<!doctype html><body><div id="panel"></div><script>' +
  'const inner=document.createElement("div"); inner.id="inner";panel.attachShadow({mode:"open"}).append(inner);' +
  'inner.attachShadow({mode:"open"}).innerHTML=' +
  JSON.stringify(goods.replace(/<script.*<\/script>/g, '')) +
  ';' +
  'window.total=0;document.addEventListener("click",()=>total++)</script>'

/**
 * 启动加载真实 MV3 `dist/` 扩展的 Chromium 持久化上下文：
 * 1. 打开扩展受信任中继页 `relay.html` 并注入测试桥 `window.reAnchorRelay`（业务页面零注入）；
 * 2. 打开三层跨源测试页并等待 3 个文档均完成 `hello` 握手；
 * 3. 返回封装好的 `request`（原始响应）、`call`（断言成功）与 `event`（等待页面事件）工具。
 */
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
    // 测试桥仅存在于扩展私有中继页上；业务测试页无任何预加载脚本、注入 API 或专用 IPC。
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

// 合成媒体卡片夹具故意不含 id 或行级业务键，且携带待剔除的私密查询参数（token/spm_id）。
const mediaBoard = `
  <header><nav class="top-nav"><a href="/channel"><span>频道</span></a></nav></header>
  <main class="feed">
    ${['alpha', 'beta']
      .map(
        (slug) => `
      <div class="media-card">
        <a class="cover" href="//media.invalid/watch/${slug}?token=private-link"><picture><img width="48" height="30" alt="同名视频"></picture></a>
        <h3><a href="//media.invalid/watch/${slug}?spm_id=private-trace"><span>同名视频</span></a></h3>
      </div>`,
      )
      .join('')}
  </main>
  <footer><a href="/channel"><span>频道</span></a></footer>`

/** 快捷夹具：基于 `setup()` 替换顶层 `document.body` 内容，并封装一次完整的点选（`capture.pick` + 点击 + 断言）辅助函数。 */
async function board(t, markup = mediaBoard) {
  const { page, relay, ...api } = await setup(t)
  await page.evaluate((html) => {
    document.body.innerHTML = html
  }, markup)
  async function pick(selector, options) {
    await api.call('capture.pick')
    const start = await relay.evaluate(() => messages.length)
    await page.locator(selector).first().click(options)
    const event = await relay.waitForFunction(
      (start) =>
        messages
          .slice(start)
          .find((m) => m.type === 'capture.picked' || m.type === 'capture.error'),
      start,
    )
    const { type, payload } = await event.jsonValue()
    assert.equal(type, 'capture.picked', payload.reason || '缺少点选结果')
    return payload
  }
  return { page, relay, pick, ...api }
}

/** 悬浮面板标准夹具：包含带 `aria-controls` 的触发器、主浮层以及位于右侧 310px 处超过 44px 阈值的无关浮层。 */
const popupBoard = `<style>
  .upload-holder { position: relative; display: inline-block; }
  .upload-popup, .unrelated-popup { display:none; position:absolute; top:24px; left:0;
    width:240px; min-height:100px; padding:16px; background:white; border:1px solid black; }
  .upload-holder:hover .upload-popup, .upload-holder:hover .unrelated-popup { display:block; }
  .unrelated-popup { left:310px; }
  #upload-trigger { height:24px; }
</style>
<div class="upload-holder">
  <button id="upload-trigger" aria-controls="upload-popup">投稿</button>
  <div id="upload-popup" class="upload-popup">
    <a id="submit-entry" href="/submit">专栏投稿</a>
    <a href="/manage">投稿管理</a>
  </div>
  <div class="unrelated-popup"><a href="/other">其他浮层</a></div>
</div>`

test('点选已展开的浮层并记住内层和整块，收起后核验且悬停重开能屏蔽', async (t) => {
  const { page, pick, call, request, event } = await board(t, popupBoard)
  await page.locator('#upload-trigger').hover()
  const opened = await call('capture.discover', { intent: '投稿悬浮面板' })
  assert.ok(
    opened.elements.some((entry) => entry.kind === 'region' && entry.name.includes('悬浮面板')),
  )
  const picked = await pick('#submit-entry')
  assert.equal(picked.fingerprint.target.popup.relation, 'idref')
  const open = await call('capture.attested', { id: picked.evidenceId })
  assert.equal(open.visible, true)
  assert.equal(open.report.count, 1)
  assert.equal(open.snapshot.expected.length, 1)
  assert.equal(open.selection.id, picked.evidenceId)
  assert.equal(open.alternatives.length, 1)
  const group = open.alternatives[0]
  assert.match(group.name, /悬浮面板/)

  assert.equal((await call('matcher.preview', picked)).count, 1)
  await page.mouse.move(700, 400)
  await event('matcher.stale')
  const hidden = await call('capture.attested', {
    id: picked.evidenceId,
    fingerprint: picked.fingerprint,
  })
  assert.equal(hidden.visible, false)
  assert.equal(hidden.snapshot.html, open.snapshot.html)
  const exactPanel = await call('capture.attested', { id: group.id })
  const panelLayer = picked.layers.find((entry) => entry.name.includes('悬浮面板'))
  assert.equal((await call('capture.layer', { id: panelLayer.id })).evidenceId, group.id)
  assert.equal(exactPanel.pick.fingerprint.target.css[0], exactPanel.pick.fingerprint.region.css)
  assert.equal(
    (await request('capture.attested', { id: group.id, fingerprint: picked.fingerprint })).ok,
    false,
  )

  await call('matcher.block', { fingerprint: exactPanel.pick.fingerprint, enabled: true })
  await page.locator('#upload-trigger').hover()
  await event('matcher.changed', 2)
  await page.locator('#submit-entry').click()
  await event('matcher.blocked')
  assert.equal(page.url(), topOrigin + '/')
  await call('matcher.block', { enabled: false })
  await page.mouse.move(700, 400)
  await page
    .locator('#upload-trigger')
    .evaluate((node) => node.setAttribute('aria-controls', 'changed-popup'))
  assert.equal((await request('capture.attested', { id: group.id })).ok, false)
})

test('有真实悬停关联的局部浮层可点空白直接取整块', async (t) => {
  const { page, pick, call, event } = await board(
    t,
    popupBoard
      .replace(' aria-controls="upload-popup"', '')
      .replace('<div class="unrelated-popup"><a href="/other">其他浮层</a></div>', ''),
  )
  await page.locator('#upload-trigger').hover()
  const picked = await pick('#upload-popup', { position: { x: 8, y: 8 } })
  assert.equal(picked.fingerprint.target.popup.relation, 'container')
  const captured = await call('capture.attested', { id: picked.evidenceId })
  assert.equal(captured.selection.kind, 'region')
  assert.equal(captured.report.count, 1)
  await page.locator('#upload-trigger').hover()
  await call('capture.pick')
  await page.keyboard.press('F8')
  const shortcut = await event('capture.picked', 2)
  assert.deepEqual(shortcut.fingerprint.target.popup, picked.fingerprint.target.popup)
})

test('重复弹层结构可通过唯一的数字后缀 ARIA 关系采集', async (t) => {
  const { page, pick } = await board(
    t,
    [1, 2]
      .map((i) =>
        popupBoard
          .replaceAll('upload-popup"', 'upload-popup-' + i + '"')
          .replace('class="upload-popup-' + i, 'class="upload-popup')
          .replaceAll('upload-trigger"', 'upload-trigger-' + i + '"'),
      )
      .join(''),
  )
  await page.locator('#upload-trigger-2').hover()
  const picked = await pick('#upload-popup-2', { position: { x: 8, y: 8 } })
  assert.equal(picked.fingerprint.target.popup.relation, 'idref')
  assert.equal(picked.fingerprint.region.css, '#upload-popup-2')
})

test('导航文字与页尾同名同址，点选嵌套 span 后应限定在导航区域', async (t) => {
  const { pick, call } = await board(t)
  const { fingerprint } = await pick('nav span')
  assert.equal(fingerprint.target.cardinality, 'one')
  const result = await call('matcher.preview', { fingerprint })
  assert.equal(result.count, 1)
  assert.equal(result.decision, 'matched')
})

test('无业务键的封面和标题链接按公开路径与卡片位置消歧，同时提供整组方案', async (t) => {
  const { pick, page, call } = await board(t)
  for (const selector of ['.cover img', 'h3 span']) {
    const picked = await pick(selector)
    assert.doesNotMatch(
      JSON.stringify(picked),
      /private-link|private-trace|spm_id|:nth-|:first-|:last-/,
    )
    const single = picked.candidates.find((c) => c.fingerprint.target.cardinality === 'one')
    const group = picked.candidates.find((c) => c.fingerprint.target.cardinality !== 'one')
    assert.ok(single)
    assert.ok(group)
    assert.equal((await call('matcher.preview', single)).count, 1)
    assert.equal((await call('matcher.preview', group)).count, 2)
    await page
      .locator('.media-card')
      .first()
      .evaluate((el) => el.parentElement.append(el))
    const target = await call('matcher.preview', single)
    assert.equal(target.decision, 'matched')
    await page
      .locator('.media-card')
      .last()
      .evaluate((el) => el.remove())
    assert.notEqual((await call('matcher.preview', single)).decision, 'matched')
    await page.evaluate((html) => {
      document.body.innerHTML = html
    }, mediaBoard)
  }
})

test('围绕当前封面扩大范围时，只合并同一卡片的封面和标题', async (t) => {
  const markup =
    '<style>.shelf{display:grid;width:1040px;grid-template-columns:repeat(5,200px);gap:10px;grid-auto-rows:112px}' +
    '.hero{grid-area:1/1/3/3}.cover{display:block;height:40px}.cover img{display:block}h3{margin:0}</style>' +
    '<div class="shelf"><section class="hero"><img alt="大图"><a href="/hero">活动入口</a></section>' +
    Array.from(
      { length: 6 },
      (_, i) =>
        '<article class="tile"><a class="cover" href="/video/tile' +
        i +
        '?spm_id=cover"><img width="200" height="40" alt="封面' +
        i +
        '"></a><h3><a href="/video/tile' +
        i +
        '?spm_id=title">标题' +
        i +
        '</a></h3><button>收藏' +
        i +
        '</button><button>分享' +
        i +
        '</button></article>',
    ).join('') +
    '</div>'
  const { call, page } = await board(t, markup)
  const intent = '扩大范围，包含下面的标题一起屏蔽'
  const { elements } = await call('capture.discover', { intent })
  const id = (name, role = 'link') =>
    elements.find((entry) => entry.name === name && entry.role === role)?.id
  const cover = id('封面2')
  const title = id('标题2')
  assert.ok(cover && title)

  // 现有草稿已包含精确的封面链接（模拟上一轮 AI 解析产物），供本轮作为扩展锚点。
  const first = await call('capture.resolve', { groups: [{ name: '封面', ids: [cover] }] })
  const selectedLayerId = first.picks[0]?.layerId
  assert.ok(selectedLayerId)
  const group = (ids) => [{ name: '当前卡片', ids }]
  const expanded = await call('capture.resolve', {
    groups: group([cover, title]),
    intent,
    selectedLayerId,
  })
  assert.equal(expanded.picks.length, 1, JSON.stringify(expanded))
  assert.deepEqual(expanded.unresolved, [])
  const [slot] = expanded.picks
  assert.equal(slot.fingerprint.target.layoutGroup.row, 1)
  assert.equal(slot.fingerprint.target.layoutGroup.column, 3)
  assert.equal((await call('matcher.preview', slot)).count, 1)
  assert.notEqual(slot.layerId, selectedLayerId)

  for (const ids of [
    [cover, id('标题0')],
    [id('收藏2', 'button'), id('分享2', 'button')],
    [id('封面0'), id('标题0')],
  ]) {
    const independent = await call('capture.resolve', {
      groups: group(ids),
      intent,
      selectedLayerId,
    })
    assert.equal(independent.picks.length, 2)
    assert.ok(independent.picks.every((item) => !item.fingerprint.target.layoutGroup))
  }

  for (const intent of ['扩大范围，但是不要包含标题', '扩大到整卡，但保留分享按钮']) {
    const excluded = await call('capture.resolve', {
      groups: group([cover, title]),
      intent,
      selectedLayerId,
    })
    assert.equal(excluded.picks.length, 2)
  }

  const titleLink = page.locator('.tile').nth(2).locator('h3 a')
  await titleLink.evaluate((el) => {
    el.href = '/video/tile2?v=another-video'
  })
  const differentContent = await call('capture.resolve', {
    groups: group([cover, title]),
    intent,
    selectedLayerId,
  })
  assert.ok(differentContent.picks.every((item) => !item.fingerprint.target.layoutGroup))
  await titleLink.evaluate((el) => {
    el.setAttribute('href', '/video/tile2?spm_id=title')
  })

  // 站点复用并替换该链接目标后，此前记录的层级不得再作为扩大到整卡的锚点。
  await page
    .locator('.tile')
    .nth(2)
    .locator('.cover')
    .evaluate((el) => {
      el.href = '/video/tile2?spm_id=cover&v=replaced'
    })
  const stale = await call('capture.resolve', {
    groups: group([cover, title]),
    intent,
    selectedLayerId,
  })
  assert.ok(stale.picks.every((item) => !item.fingerprint.target.layoutGroup))
})

test('完全相同的重复链接只能整组，禁止将其当作可验证的单项', async (t) => {
  const links = '<a class="tile" href="/same"><span>相同</span></a>'
  const { pick, call } = await board(t, '<main>' + links.repeat(3) + '</main>')
  const picked = await pick('.tile span')
  assert.equal(picked.clarification.kind, 'ambiguous')
  assert.ok(picked.candidates.every((c) => c.fingerprint.target.cardinality !== 'one'))
  assert.equal((await call('matcher.preview', picked)).count, 3)
})

test('同构的普通控件可以显式选用局部位置，结构增加项后停止命中', async (t) => {
  const { pick, call, page } = await board(
    t,
    '<div id="actions">' + '<button>查看</button>'.repeat(3) + '</div>',
  )
  const picked = await pick('#actions button:nth-child(2)')
  assert.equal(picked.clarification.kind, 'ambiguous')
  const position = picked.candidates.find((item) => item.name === '当前区域内的位置')
  assert.equal(position.fingerprint.region.css, '#actions')
  const report = await call('matcher.preview', position)
  assert.equal(report.count, 1)
  await page.locator('#actions').evaluate((el) => el.prepend(document.createElement('span')))
  const changed = await call('matcher.preview', position)
  assert.equal(changed.count, 0)
})

/** 导航专题条夹具：混有长文本、透明链接、隐藏链接和带私密参数的公开链接。 */
const strip =
  '<div class="topic-strip" style="padding:20px">' +
  '<span>private-label' +
  '动态菜单'.repeat(36) +
  '</span>' +
  '<div style="opacity:0"><a href="/hidden">透明入口</a></div>' +
  '<div class="entries"><a href="/category/a?token=private-token">专题一</a><a href="/category/b">专题二</a></div>' +
  '<div><a href="/category/c">专题三</a><a href="/more" hidden>隐藏入口</a><button data-act="all">全部分区</button></div>' +
  '</div>'

/** 点击容器左上角留白处的偏移选项。 */
const padding = { position: { x: 6, y: 6 } }

/** 生成同结构多条目榜单模块 HTML（含标题栏“更多”链接与 12 条带 token 查询串的动态条目）。 */
function ranking(heading, slug) {
  const links = Array.from(
    { length: 12 },
    (_, i) =>
      '<li><a class="item-title" href="/episode/' +
      slug +
      '-' +
      i +
      '?token=private-token"><span>动态条目' +
      i +
      '</span></a></li>',
  ).join('')
  return (
    '<div class="ranking-block" style="width:320px;padding:12px">' +
    '<div class="caption"><h3 class="module-title"><span>' +
    heading +
    '</span></h3><a href="/more/' +
    slug +
    '">更多</a></div>' +
    '<ul class="entries" style="padding:12px">' +
    links +
    '</ul></div>'
  )
}

test('同构榜单按局部标题识别，点留白、标题或列表间隙均选整块，点普通链接保留原行为', async (t) => {
  const { pick, page, call } = await board(
    t,
    ranking('本周热榜', 'current') + ranking('经典回顾', 'classic'),
  )
  for (const [selector, options] of [
    ['.ranking-block', padding],
    ['h3 span', undefined],
    ['ul.entries', padding],
  ]) {
    const picked = await pick(selector, options)
    assert.deepEqual(picked.clarification, { kind: 'region', linkCount: 13, heading: '本周热榜' })
    assert.deepEqual(
      picked.candidates.map((c) => [c.fingerprint.target.cardinality, c.count]),
      [
        ['one', 1],
        ['many', 13],
      ],
    )
    assert.doesNotMatch(JSON.stringify(picked), /动态条目|private-|:nth-|:first-|:last-/)
    const [whole, group] = picked.candidates
    assert.equal((await call('matcher.preview', whole)).count, 1)
    assert.equal((await call('matcher.preview', group)).count, 13)
    const sample = await call('capture.snapshot', whole)
    assert.match(JSON.stringify(sample), /本周热榜/)
    assert.match(sample.html, /经典回顾/)
  }
  const direct = await pick('.item-title span')
  assert.notEqual(direct.clarification?.kind, 'region')
  assert.equal(direct.fingerprint.target.cardinality, 'one')
  await page.evaluate(() => document.addEventListener('click', (e) => e.preventDefault(), true))
  const picked = await pick('h3 span')
  await call('matcher.block', { ...picked, enabled: true })
  await page.locator('.ranking-block').first().locator('.item-title span').first().click()
  assert.deepEqual(await page.evaluate(() => events), [])
  await page.locator('.ranking-block').last().locator('.item-title span').first().click()
  assert.equal(await page.evaluate(() => events.length), 1)
})

test('榜单重排、项目更新和同名文章不改变范围，标题重复或丢失会撤销命中', async (t) => {
  const { pick, page, call } = await board(
    t,
    ranking('本周热榜', 'current') + ranking('经典回顾', 'classic'),
  )
  const picked = await pick('.ranking-block', padding)
  assert.equal(picked.candidates.length, 2)
  const [whole, group] = picked.candidates
  await page.evaluate(() => document.addEventListener('click', (e) => e.preventDefault(), true))
  await call('matcher.block', { ...whole, enabled: true })
  await page
    .locator('.ranking-block')
    .first()
    .evaluate((el) => {
      const replacement = el.cloneNode(true)
      replacement.querySelector('.item-title').textContent = '新作品'
      el.parentElement.append(replacement)
      el.remove()
      document.querySelector('.item-title').textContent = '本周热榜'
    })
  assert.equal((await call('matcher.preview', whole)).count, 1)
  assert.ok((await call('matcher.preview', group)).items.includes('新作品'))
  await page
    .locator('h3 span')
    .first()
    .evaluate((el) => (el.textContent = '本周热榜'))
  for (const c of [whole, group]) {
    const result = await call('matcher.preview', c)
    assert.notEqual(result.decision, 'matched')
    assert.equal(result.count, 0)
  }
  const duplicate = await pick('.ranking-block', padding)
  assert.deepEqual(duplicate.candidates, [])
  assert.equal(duplicate.clarification.reason, 'duplicate')
  async function clickBoth() {
    for (const block of await page.locator('.ranking-block').all())
      await block.locator('.item-title').first().click()
  }
  await clickBoth()
  assert.equal(await page.evaluate(() => events.length), 2)
  await page
    .locator('h3 span')
    .evaluateAll((nodes) => nodes.forEach((el) => (el.textContent = '已更名')))
  assert.notEqual((await call('matcher.preview', whole)).decision, 'matched')
  await clickBoth()
  assert.equal(await page.evaluate(() => events.length), 4)
})

test('多层非语义标题、标题栏空白与静态重建均定位同一模块，标题旁链接仍为控件', async (t) => {
  function deepPanel(title, slug) {
    return (
      '<div id="switch" class="dashboard-block content-wrap" style="width:340px;padding:15px">' +
      '<div class="panel-head" style="padding:12px"><div class="section-title-wrapper"><div class="title-left"><div class="module-title-name">' +
      title +
      '</div></div><a class="title-right" href="/more/' +
      slug +
      '">更多内容</a></div></div>' +
      '<div class="panel-body" style="padding:12px"><a href="/item/' +
      slug +
      '">条目一</a><a href="/second/' +
      slug +
      '">条目二</a><a href="/hidden" style="display:none">隐藏</a></div></div>'
    )
  }
  const { pick, page, call } = await board(
    t,
    '<div class="dashboard">' +
      deepPanel('本周精选', 'featured') +
      deepPanel('新作预告', 'upcoming') +
      '</div>',
  )
  const direct = await pick('.title-right')
  assert.equal(direct.clarification, undefined)
  assert.equal(direct.fingerprint.target.cardinality, 'one')
  for (const selector of ['.module-title-name', '.panel-head', '.panel-body', '.dashboard-block']) {
    const picked = await pick(selector, selector === '.module-title-name' ? undefined : padding)
    assert.deepEqual(picked.clarification, { kind: 'region', linkCount: 3, heading: '本周精选' })
    assert.equal(picked.candidates.length, 2)
    for (const candidate of picked.candidates)
      assert.equal(candidate.fingerprint.region.heading.equals, '本周精选')
  }
  const picked = await pick('.module-title-name')
  const snapshot = await call('capture.snapshot', picked)
  assert.match(snapshot.html, /新作预告/)
  await page.evaluate((html) => {
    const source = new DOMParser().parseFromString(html, 'text/html')
    document.body.replaceChildren(...source.body.childNodes)
  }, snapshot.html)
  assert.deepEqual((await call('matcher.preview', picked)).actual, snapshot.expected)
  for (const candidate of picked.candidates)
    assert.equal((await call('matcher.preview', candidate)).count, candidate.count)
})

/** 视频播放页夹具：含一级主标题 `<h1>`、`<video>` 播放器及下方操作栏。 */
const playerColumn = `
  <div class="watch-column" style="width:66%;padding:12px">
    <div class="watch-info">
      <div><h1 class="video-title" title="决赛回顾" style="margin:0"><span>决赛</span>回顾</h1></div>
      <div>播放次数</div>
    </div>
    <video width="480" height="270"></video>
    <div><button>点赞</button><button>分享</button></div>
  </div>`

test('主标题只选标题本身，仍能手动选择外层和返回标题', async (t) => {
  const { pick, call } = await board(t, playerColumn)
  const heading = await pick('h1 span')
  assert.equal(heading.layerId, heading.layers[1].id)
  assert.match(heading.layers[1].name, /^标题 · /)
  assert.notEqual(heading.clarification?.kind, 'region')
  assert.equal((await call('matcher.preview', heading)).count, 1)
  const outer = await call('capture.layer', { id: heading.layers.at(-1).id })
  assert.equal(outer.clarification?.kind, 'region')
  const back = await call('capture.layer', { id: heading.layerId })
  assert.deepEqual(back.fingerprint, heading.fingerprint)
  assert.deepEqual((await pick('h1')).fingerprint, heading.fingerprint)
})

test('非标准视频标题不扩到整栏，主标题中的交互控件仍可单独选择', async (t) => {
  const markup =
    playerColumn.replace('<h1', '<div').replace('</h1>', '</div>') +
    '<h1><a href="/related"><span>相关内容</span></a></h1>'
  const { pick } = await board(t, markup)
  const title = await pick('.video-title span')
  assert.equal(title.layerId, title.layers[1].id)
  assert.notEqual(title.clarification?.kind, 'region')
  const link = await pick('h1 a span')
  assert.match(link.layers.find((layer) => layer.id === link.layerId).name, /^链接 · /)
})

test('蓝色外框覆盖实际目标，榜单标题选整块，视频标题、链接及按钮单独选', async (t) => {
  const markup =
    ranking('本周热榜', 'current').replace('</ul>', '</ul><button>换一批</button>') +
    ranking('经典回顾', 'classic') +
    playerColumn
  const { page, call } = await board(t, markup)
  const cdp = await page.context().newCDPSession(page)
  await call('capture.pick')
  // 仅在合成测试页读取扩展自己绘制的闭合覆盖层，不更改内容脚本。
  async function checkBox(source, expected, options) {
    await page.locator(source).first().hover(options)
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
    const html = root.children.find((node) => node.nodeName === 'HTML')
    const overlay = html.children.find(
      (node) => node.shadowRoots?.length && node.attributes?.includes('inert'),
    )
    const box = overlay?.shadowRoots[0]?.children?.[0]
    assert.ok(box, source)
    assert.match(box.attributes.join('|'), /rgb\(7, 87, 255\)/)
    assert.doesNotMatch(box.attributes.join('|'), /background/)
    const { model } = await cdp.send('DOM.getBoxModel', { nodeId: box.nodeId })
    const rect = await page.locator(expected).first().boundingBox()
    const { x, y, width, height } = rect
    const expectedCorners = [x, y, x + width, y, x + width, y + height, x, y + height]
    assert.ok(
      model.border.every((n, i) => Math.abs(n - expectedCorners[i]) < 1),
      source + ' -> ' + expected,
    )
  }
  await checkBox('h3 span', '.ranking-block')
  await checkBox('.ranking-block', '.ranking-block', padding)
  await checkBox('.caption a', '.caption a')
  await checkBox('button', 'button')
  await checkBox('h1 span', 'h1')
  await call('capture.cancel')
  await cdp.detach()
})

test('敏感标题不得作为澄清或指纹依据', async (t) => {
  const { pick } = await board(
    t,
    ranking('private@example.invalid', 'current') + ranking('经典回顾', 'classic'),
  )
  const picked = await pick('.ranking-block', padding)
  assert.deepEqual(picked.candidates, [])
  assert.equal(picked.clarification.heading, undefined)
  assert.doesNotMatch(JSON.stringify(picked), /private-|example.invalid/)
})

test('点选导航空白处可核实整块和区内可见链接，重绘重排后仍可定位，不影响区外', async (t) => {
  const { pick, page, call } = await board(
    t,
    '<header>' +
      strip +
      '</header><main>' +
      '<div></div>'.repeat(450) +
      '</main><footer><a href="/category/a" data-op="outside">专题一</a></footer>',
  )
  const picked = await pick('.topic-strip', padding)
  assert.deepEqual(picked.clarification, { kind: 'region', linkCount: 3 })
  assert.deepEqual(
    picked.candidates.map((c) => [c.fingerprint.target.cardinality, c.count]),
    [
      ['one', 1],
      ['many', 3],
    ],
  )
  assert.doesNotMatch(JSON.stringify(picked), /private-|专题一|:nth-|:first-|:last-/)
  const [whole, links] = picked.candidates
  const initial = await call('matcher.preview', whole)
  assert.equal(initial.count, 1)
  assert.doesNotMatch(JSON.stringify(initial), /private-|专题一/)
  assert.match((await call('capture.snapshot', whole)).html, /topic-strip/)
  assert.deepEqual((await call('matcher.preview', links)).items, ['专题一', '专题二', '专题三'])
  await page.locator('.topic-strip').evaluate((node) => {
    const replacement = node.cloneNode(true)
    replacement.querySelector('span').textContent = '动态徽标 100'
    replacement
      .querySelector('.entries')
      .insertAdjacentHTML('afterbegin', '<a href="/more">新增入口</a>')
    node.replaceWith(replacement)
  })
  assert.equal((await call('matcher.preview', whole)).count, 1)
  assert.equal((await call('matcher.preview', links)).count, 4)
  await call('matcher.block', { ...whole, enabled: true })
  await page.locator('.topic-strip button').click()
  await page.locator('footer a').evaluate((el) => {
    el.addEventListener('click', (e) => e.preventDefault())
    el.click()
  })
  assert.deepEqual(await page.evaluate(() => events), ['outside'])
  await call('matcher.block', { enabled: false })
  await page.locator('.topic-strip').evaluate((node) => node.replaceChildren())
  assert.notEqual((await call('matcher.preview', whole)).decision, 'matched')
})

test('手点与对话定位同一自定义页眉，隐藏上传器不进入快照，敏感控件会阻止整区匹配', async (t) => {
  const { pick, page, call } = await board(
    t,
    '<site-bar role="banner" style="display:block"><div class="layout" style="padding:18px">' +
      '<a href="/">首页</a><input type="search"><button>查找</button><a href="/signin">登录</a>' +
      '<input type="file" id="upload-probe" style="display:none"></div></site-bar>' +
      '<div class="layout"><a href="/">首页</a></div>',
  )
  const clicked = await pick('.layout', padding)
  const [css] = clicked.fingerprint.target.css
  assert.equal(css, 'site-bar[role="banner"]')
  const { elements } = await call('capture.discover')
  const banner = elements.find((e) => e.role === 'banner')
  const resolve = () => call('capture.resolve', { groups: [{ name: '页眉', ids: [banner.id] }] })
  const result = await resolve()
  assert.deepEqual(result.unresolved, [])
  assert.equal(result.picks.length, 1)
  const [choice] = result.picks
  assert.deepEqual(choice.fingerprint.target.css, [css])
  assert.equal((await call('matcher.preview', choice)).count, 1)
  assert.doesNotMatch((await call('capture.snapshot', choice)).html, /upload-probe/)
  const upload = page.locator('#upload-probe')
  await upload.evaluate((input) => {
    input.style.display = ''
    input.hidden = true
  })
  assert.equal((await call('matcher.preview', choice)).count, 1)
  await upload.evaluate((input) => {
    input.hidden = false
    input.style.opacity = '0'
  })
  const rejected = async () => {
    assert.notEqual((await call('matcher.preview', choice)).decision, 'matched')
    assert.deepEqual(await resolve(), {
      picks: [],
      unresolved: ['页眉'],
      issues: [{ name: '页眉', code: 'sensitive' }],
    })
  }
  await rejected()
  await upload.evaluate((input) => {
    input.hidden = true
    input.type = 'password'
  })
  await rejected()
  for (const token of ['one-time-code', 'cc-number']) {
    await upload.evaluate((input, value) => {
      input.type = 'text'
      input.autocomplete = value
    }, token)
    await rejected()
  }
})

test('上下两排分别定位，新增标签仍命中整条分类栏，不扩大到上方导航或单个标签', async (t) => {
  const { page, call, pick } = await board(
    t,
    '<div role="toolbar"><button>设置</button><button>登录</button></div>' +
      '<category-list role="tablist" style="display:block;padding:12px">' +
      '<topic-tag role="tab">全部</topic-tag><topic-tag role="tab">游戏</topic-tag>' +
      '</category-list><main aria-busy="true">异步加载中</main>',
  )
  const { elements } = await call('capture.discover')
  for (const role of ['toolbar', 'tablist']) {
    const region = elements.find((e) => e.role === role && e.kind === 'region')
    const { picks, unresolved } = await call('capture.resolve', {
      groups: [{ name: '整行', ids: [region.id] }],
    })
    assert.deepEqual(unresolved, [])
    assert.equal(picks.length, 1)
    const [css] = picks[0].fingerprint.target.css
    assert.equal(await page.locator(css).getAttribute('role'), role)
    if (role === 'tablist') {
      const manual = await pick('category-list', padding)
      assert.deepEqual(manual.fingerprint.target.css, [css])
      assert.match(manual.intent, /分类标签栏/)
      await page.locator(css).evaluate((bar) => {
        bar.innerHTML = '<button role="tab">音乐</button><button role="tab">体育</button>'
      })
    }
    assert.equal((await call('matcher.preview', picks[0])).count, 1)
  }
})

test('多个同类地标按无障碍名称区分，无语义包装通过同级标签结构定位', async (t) => {
  const { page, call } = await board(
    t,
    '<nav aria-label="功能"><button>工具</button><button>设置</button></nav>' +
      '<nav aria-label="账户"><button>主页</button><button>登录</button></nav>' +
      '<div style="display:flex;justify-content:space-between">' +
      '<topic-item role="tab">全部</topic-item><topic-item role="tab">音乐</topic-item>' +
      '</div><div><a href="/other">其他</a></div>',
  )
  const { elements } = await call('capture.discover')
  for (const [label, expected] of [
    ['工具', 'nav[aria-label="功能"]'],
    ['登录', 'nav[aria-label="账户"]'],
    ['音乐', 'div:has(> [role=tab])'],
  ]) {
    const id = elements.find((e) => e.name === label).parentId
    const { picks } = await call('capture.resolve', { groups: [{ name: '选中这行', ids: [id] }] })
    assert.equal(picks.length, 1)
    const [css] = picks[0].fingerprint.target.css
    assert.equal(
      await page.locator(css).evaluate((el, selector) => el.matches(selector), expected),
      true,
    )
    assert.equal((await call('matcher.preview', picks[0])).count, 1)
  }
})

test('异构链接逐个核实，同类卡片保留动态规则，任一目标无法区分时拒绝整组', async (t) => {
  const { page, call } = await board(
    t,
    '<header><a href="/">首页</a><a href="/login">登录</a></header>' +
      '<nav><a class="topic" href="/a">文学</a><a class="topic" href="/b">艺术</a></nav>' +
      '<footer><a href="/help">帮助</a><a href="/help">帮助</a></footer>',
  )
  const { elements } = await call('capture.discover')
  const resolve = (...names) =>
    call('capture.resolve', {
      groups: [
        {
          name: '入口',
          ids: names.map((name) => elements.find((e) => e.role === 'link' && e.name === name).id),
        },
      ],
    })
  const links = await resolve('首页', '登录')
  assert.deepEqual(links.unresolved, [])
  assert.deepEqual(
    links.picks.map((p) => p.name),
    ['首页', '登录'],
  )
  for (const choice of links.picks) assert.equal((await call('matcher.preview', choice)).count, 1)
  const family = await resolve('文学', '艺术')
  assert.equal(family.picks.length, 1)
  assert.equal(family.picks[0].fingerprint.target.cardinality, 'many')
  await page
    .locator('nav')
    .evaluate((nav) => nav.insertAdjacentHTML('afterbegin', '<a class="topic" href="/c">科学</a>'))
  assert.equal((await call('matcher.preview', family.picks[0])).count, 3)
  assert.deepEqual(await resolve('首页', '帮助'), {
    picks: [],
    unresolved: ['入口'],
    issues: [{ name: '入口', code: 'unverified' }],
  })
})

test('相同区域无法消歧时保留线索，无候选可发布；重复普通控件也可澄清', async (t) => {
  const { pick, call, relay } = await board(
    t,
    strip.repeat(2) + '<button>查看</button><button>查看</button>',
  )
  for (const [selector, options] of [
    ['.topic-strip', padding],
    ['body > button', undefined],
  ]) {
    const picked = await pick(selector, options)
    assert.ok(picked.clarification)
    assert.deepEqual(picked.candidates, [])
    assert.ok(picked.fingerprint)
    assert.notEqual((await call('matcher.preview', picked)).decision, 'matched')
    assert.doesNotMatch(JSON.stringify(picked), /private-|:nth-|:first-|:last-/)
  }
  assert.equal(await relay.evaluate(() => messages.some((m) => m.type === 'capture.error')), false)
})

test('跨源子文档中的导航与普通歧义线索都保留完整作用域，点入口仍定位链接', async (t) => {
  const { page, peers, call, event } = await setup(t)
  const peer = peers.find((peer) => peer.url.startsWith(deepOrigin))
  const deepPage = page.frame({ url: deepOrigin + '/inner' })
  await deepPage.evaluate((html) => {
    const root = document.getElementById('panel').shadowRoot.querySelector('#inner').shadowRoot
    root.innerHTML = html
  }, '<nav class="topic-strip" style="padding:10px"><span class="entries"><a href="/a">甲</a><a href="/b">乙</a><a href="/c">丙</a></span></nav><button class="duplicate">复制</button><button class="duplicate">复制</button>')
  async function pick(selector, index, options) {
    await call('capture.pick', {}, peer)
    await deepPage.locator(selector).first().click(options)
    return event('capture.picked', index)
  }
  const region = await pick('.topic-strip', 1, padding)
  assert.deepEqual(region.clarification, { kind: 'region', linkCount: 3 })
  for (const candidate of region.candidates) {
    assert.equal(candidate.fingerprint.scope.roots.length, 4)
    assert.equal((await call('matcher.preview', candidate)).count, candidate.count)
  }
  const link = await pick('.entries a', 2)
  assert.equal(link.clarification, undefined)
  assert.equal(link.fingerprint.target.cardinality, 'one')
  const ambiguous = await pick('.duplicate', 3)
  assert.deepEqual(ambiguous.candidates, [])
  assert.deepEqual(ambiguous.fingerprint.scope, region.fingerprint.scope)
})

test('遮挡层和含密码输入的区域不进入澄清', async (t) => {
  const { page, call, event, relay } = await board(
    t,
    '<div class="login-panel-popover" style="padding:20px">' +
      strip +
      '</div>' +
      '<nav style="padding:20px"><input type="password" value="private-password"><a href="/a">首页</a><a href="/b">频道</a></nav>' +
      '<button>查看</button><button>查看</button>',
  )
  await call('capture.pick')
  await page.locator('.login-panel-popover').click(padding)
  assert.equal((await event('capture.error')).reason, 'OBSCURED_TARGET')
  await call('capture.pick')
  await page.locator('nav').click(padding)
  assert.equal((await event('capture.error', 2)).reason, 'SENSITIVE_CONTROL')
  assert.equal(await relay.evaluate(() => messages.some((m) => m.type === 'capture.picked')), false)
})

test('点选中突然出现的遮罩和页面布局层单独提示，不采集整个布局，不穿透', async (t) => {
  const { page, call, relay, event, pick } = await board(t)
  const img = page.locator('.cover img').first()
  await call('capture.pick')
  await img.hover()
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div class="login-panel-popover" style="position:fixed;inset:0"><button>扫码登录</button></div>',
    )
  })
  const rect = await img.boundingBox()
  await page.mouse.click(rect.x + 4, rect.y + 4)
  assert.equal((await event('capture.error')).reason, 'OBSCURED_TARGET')
  await event('capture.cancelled')
  assert.equal(await relay.evaluate(() => messages.some((m) => m.type === 'capture.picked')), false)
  assert.deepEqual(await page.evaluate(() => events), [])
  await page.locator('.login-panel-popover').evaluate((el) => el.remove())
  await call('capture.pick')
  await page.mouse.click(1, 1)
  assert.equal((await event('capture.error', 2)).reason, 'OBSCURED_TARGET')
  await event('capture.cancelled', 2)
  assert.equal((await pick('nav span')).fingerprint.target.cardinality, 'one')
})

test('同址同类封面不会因实时计数不同而被误作唯一单项，采集时丢弃私密属性', async (t) => {
  const markup = ['AAA', 'BBB']
    .map(
      (sig, i) =>
        '<article data-signature="private' +
        sig +
        '"><a href="/watch?v=private' +
        sig +
        '#privatefragment"><img width="48" height="30"><span>播放 ' +
        i +
        '</span></a></article>',
    )
    .join('')
  const { pick, call } = await board(t, '<main>' + markup + '</main>')
  const picked = await pick('img')
  assert.doesNotMatch(JSON.stringify(picked), /private|signature|播放/)
  assert.deepEqual(
    picked.candidates.map((c) => c.fingerprint.target.cardinality),
    ['many'],
  )
  assert.equal((await call('matcher.preview', picked)).count, 2)
})

test('同一结构散落在互不关联的区域时，不能把其他区域纳入整组', async (t) => {
  const area =
    '<section><a class="tile" href="/a">视频</a><a class="tile" href="/b">视频</a></section>'
  const { pick, call } = await board(
    t,
    '<main>' + area + area.replace('/a', '/c').replace('/b', '/d') + '</main>',
  )
  const picked = await pick('.tile')
  assert.equal((await call('matcher.preview', picked)).count, 1)
  assert.ok(picked.candidates.every((c) => c.fingerprint.target.cardinality === 'one'))
})

test('同一区域的同类包装层按直接子项分组，不含展开菜单的同类链接', async (t) => {
  const markup =
    '<div class="navigation"><div class="entry"><a class="trigger" href="/a">频道</a><div class="entry"><a class="trigger" href="/other">弹出菜单</a></div></div><div class="entry"><a class="trigger" href="/b">首页</a></div></div>'
  const { pick, call } = await board(t, markup)
  const picked = await pick('.trigger')
  const group = picked.candidates.find((c) => c.fingerprint.target.cardinality === 'many')
  assert.ok(group)
  assert.deepEqual((await call('matcher.preview', group)).items, ['频道', '首页'])
})

test('SPA 改变路径后点选的定位器可从当前视图立即预览', async (t) => {
  const { page, pick, call } = await board(
    t,
    '<main><a href="/unique"><span>专题导航</span></a></main>',
  )
  await page.evaluate(() => history.pushState({}, '', '/discover?token=secret-opaque'))
  const picked = await pick('span')
  assert.equal(picked.fingerprint.scope.pathPrefix, '/discover')
  assert.equal((await call('matcher.preview', picked)).count, 1)
})

test('动态封面无标题，旁侧轮播、埋点与播放次数更新不影响保存，目标替换会失效', async (t) => {
  const { page, pick, call, relay, event } = await board(
    t,
    mediaBoard.replaceAll('alt="同名视频"', 'alt=""') +
      '<aside><a class="cover" href="/suggest"><img width="40" height="30"></a></aside>',
  )
  const picked = await pick('.cover img')
  assert.equal(picked.intent, '定位封面链接「同名视频」')
  assert.equal(picked.candidates[0].count, 1)
  const group = picked.candidates.find((c) => c.fingerprint.target.cardinality === 'many')
  assert.equal((await call('matcher.preview', group)).count, 2)
  const before = await call('matcher.preview', picked)
  await page.evaluate(() => {
    const other = document.querySelector('aside')
    const link = document.querySelector('.cover')
    for (let i = 0; i < 20; i++) {
      other.setAttribute('data-counter', String(i))
      other.append('新推荐')
      link.append('播放 ' + i)
      link.setAttribute('href', '//media.invalid/watch/alpha?spm_id=' + i)
    }
  })
  await page.waitForTimeout(180)
  const after = await call('matcher.preview', picked)
  assert.equal(after.decision, 'matched')
  assert.deepEqual(after.items, before.items)
  assert.equal(after.contextRevision, before.contextRevision)
  assert.equal(await relay.evaluate(() => messages.some((m) => m.type === 'matcher.stale')), false)
  await page
    .locator('.cover')
    .first()
    .evaluate((el) => el.replaceWith(el.cloneNode(true)))
  assert.ok((await event('matcher.stale')).contextRevision > before.contextRevision)
})

test('播放数据不作标题，没有唯一同址文案时封面使用固定意图', async (t) => {
  const { pick, page, call } = await board(
    t,
    '<main><a aria-label="13.3万 59 01:34" href="/watch/only"><img width="48" height="30"><span>13.3万 59 01:34</span></a></main>',
  )
  const picked = await pick('img')
  assert.equal(picked.intent, '定位封面链接')
  assert.doesNotMatch(JSON.stringify(picked), /13.3万|01:34/)
  const first = await call('matcher.preview', picked)
  await page.locator('a').evaluate((el) => el.setAttribute('aria-label', '14.5万 65 01:34'))
  const second = await call('matcher.preview', picked)
  assert.deepEqual(first.items, ['封面链接'])
  assert.deepEqual(second.items, first.items)
  assert.equal(first.contextRevision, second.contextRevision)
})

test('Esc、手动取消及敏感控件错误均退出点选，双击点选不会穿透至业务处理', async (t) => {
  const { page, call, event } = await setup(t)
  const target = page.locator('article button').first()
  await call('capture.pick')
  await target.dblclick()
  await event('capture.picked')
  await call('capture.stop')
  assert.deepEqual(await page.evaluate(() => events), [])
  await call('capture.pick')
  await page.keyboard.press('Escape')
  await event('capture.cancelled')
  await target.click()
  await call('capture.pick')
  await call('capture.cancel')
  await target.click()
  await call('capture.pick')
  await page.locator('input[type=password]').click()
  assert.equal((await event('capture.error')).reason, 'SENSITIVE_CONTROL')
  await event('capture.cancelled', 2)
  await target.click()
  assert.deepEqual(await page.evaluate(() => events), ['A', 'A', 'A'])
})

test('MV3 对真实事件拦截、采集、快照、动态屏蔽', async (t) => {
  const { page, call, request, event, top } = await setup(t)
  assert.equal(await page.evaluate(() => window.reAnchorRelay), undefined)
  assert.equal(
    (await request('capture.pick', {}, { ...top, documentEpoch: 'expired' })).error,
    'STALE_DOCUMENT',
  )
  const nav = page.locator('nav button')
  await nav.click()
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
  assert.equal(snapshot.expected.length, 2)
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
    // 插入新行后立即在同一个 JS 任务内同步触发 click（此时 MutationObserver 尚未投递），验证实时拦截。
    section.lastElementChild.querySelector('button').click()
  }, row('C'))
  await event('matcher.stale')
  assert.equal((await event('matcher.changed', 2)).count, 3)
  assert.deepEqual(await page.evaluate(() => window.events), ['open', 'address'])
  await call('matcher.block', { enabled: false })
  await first.click()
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
  const snapshot = await call('capture.snapshot', { fingerprint })
  assert.ok(snapshot.localRoot)
  assert.equal(snapshot.expected.length, 2)
  assert.ok(snapshot.rect.x > 0)
  await button.click()
  assert.equal(await frame.evaluate(() => window.total), 1)
  await frame.evaluate(() => {
    const root = document.getElementById('panel').shadowRoot.querySelector('#inner').shadowRoot
    for (const row of root.querySelectorAll('article')) {
      row.className = 'sku-line'
      const button = row.querySelector('button')
      button.className = 'new-link'
      button.dataset.op = 'manage-item'
    }
  })
  assert.equal((await call('matcher.preview', { fingerprint })).decision, 'mismatch')
})

test('显式登录挑战阻止预览及快照，忽略隐藏和改密表单', async (t) => {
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
  assert.equal((await preview()).decision, 'matched')
  await page.evaluate(() => (document.getElementById('gate').style.opacity = '1'))
  const redirected = structuredClone(fingerprint)
  redirected.scope.pathPrefix = '/former-page'
  for (const result of [
    await preview(),
    await call('matcher.preview', { fingerprint: redirected }),
  ]) {
    assert.equal(result.decision, 'unavailable')
    assert.equal(result.reasonCode, 'AUTH_EXPIRED')
    assert.equal(result.count, 0)
    assert.doesNotMatch(JSON.stringify(result), /private|credential|example.invalid/)
  }
  assert.equal((await request('capture.snapshot', { fingerprint })).error, 'AUTH_EXPIRED')
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await page.evaluate(() => document.getElementById('gate').remove())
  assert.equal((await preview()).decision, 'matched')
})

/** 构造单条最小长期屏蔽守卫规则（用于测试 `policy.apply` 的优先级仲裁与跨文档同步）。 */
function guard(id, css, mask = 'overlay') {
  return {
    id,
    revision: 1,
    enabled: true,
    mask,
    fingerprint: {
      schemaVersion: 1,
      enginePolicy: 'dom-v1',
      intent: '屏蔽' + id,
      scope: { origin: topOrigin, pathPrefix: '/', roots: [] },
      target: { cardinality: 'one', css: [css], must: [], signals: [], exclude: [] },
      verify: { ready: 'documentReady', coverage: 'target', empty: 'reject' },
    },
  }
}

/** 等待中继页收到的最新一条 `policy.status` 事件中的生效 ID 集合与预期完全一致。 */
async function latest(relay, ids) {
  await relay.waitForFunction((expected) => {
    const last = messages.filter((m) => m.type === 'policy.status').at(-1)
    return last && last.payload.ids.slice().sort().join(',') === expected.slice().sort().join(',')
  }, ids)
}

/** 通过 CDP `DOM.getDocument({ pierce: true })` 穿透读取闭合 Shadow 覆盖层内当前绘制的所有框体样式属性。 */
async function masks(page) {
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  )
  const cdp = await page.context().newCDPSession(page)
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
    const html = root.children.find((node) => node.nodeName === 'HTML')
    const overlay = html.children.find(
      (node) => node.shadowRoots?.length && node.attributes?.includes('inert'),
    )
    return (overlay?.shadowRoots[0]?.children ?? []).map((box) => box.attributes.join('|'))
  } finally {
    await cdp.detach()
  }
}

test('点选小图标优先完整按钮，同尺寸包装可回退到任意原层级，选中保持橙色外框', async (t) => {
  const { pick, page, call, request } = await board(
    t,
    '<div style="display:inline-flex"><span style="display:inline-flex"><button><i style="display:block;width:4px;height:4px"></i>赞</button></span></div>',
  )
  const picked = await pick('i')
  const { layers, layerId } = picked
  assert.equal(layers.length, 4)
  assert.equal(layerId, layers.at(-1).id)
  const button = await call('capture.layer', { id: layers[1].id })
  assert.deepEqual(button.layers, layers)
  assert.equal(button.layerId, layers[1].id)
  assert.equal(button.fingerprint.target.must[0].equals, 'button')
  assert.equal((await call('matcher.preview', button)).count, 1)
  const [outline] = await masks(page)
  assert.match(outline, /rgb\(239, 73, 0\)/)
  assert.doesNotMatch(outline, /background/)
  const tiny = await call('capture.layer', { id: layers[0].id })
  assert.deepEqual(tiny.layers, layers)
  assert.equal((await call('matcher.preview', tiny)).count, 1)
  await page.locator('button').evaluate((el) => el.replaceWith(el.cloneNode(true)))
  assert.equal((await request('capture.layer', { id: button.layerId })).error, 'STALE_ELEMENT')
})

test('无点选发现真实目标，同名控件按区域拆分，重复复核保留完整组证据，替换元素使证据过期', async (t) => {
  const { call, page, event } = await board(
    t,
    '<nav aria-label="视频操作"><button aria-label="点赞">123</button><button>投币</button><button hidden>隐藏</button></nav>' +
      '<section><h2>评论</h2><button aria-label="点赞">5</button></section>',
  )
  const { elements, truncated } = await call('capture.discover')
  assert.equal(truncated, false)
  assert.ok(!elements.some((el) => el.name === '隐藏'))
  const actions = elements.filter((el) => el.role === 'button' && el.region.includes('视频操作'))
  assert.deepEqual(
    actions.map((el) => el.name),
    ['点赞', '投币'],
  )
  assert.ok(actions.every((el) => el.rect.width > 0 && el.rect.height > 0))
  const groups = [{ name: '屏蔽点赞和投币', ids: actions.map((el) => el.id) }]
  const { picks, unresolved } = await call('capture.resolve', {
    groups,
    intent: '只屏蔽视频点赞和投币',
  })
  assert.deepEqual(unresolved, [])
  assert.deepEqual(
    picks.map((p) => p.name),
    ['点赞', '投币'],
  )
  const fingerprints = picks.map((p) => p.fingerprint)
  const preview = async () => (await call('matcher.previewGroup', { fingerprints })).results
  const before = await preview()
  assert.deepEqual(
    before.map((r) => r.items),
    [['点赞'], ['投币']],
  )
  assert.equal((await masks(page)).length, 2)
  for (const fingerprint of fingerprints)
    assert.equal((await call('capture.snapshot', { fingerprint })).expected.length, 1)
  const after = await preview()
  assert.deepEqual(
    after.map((r) => r.contextRevision),
    before.map((r) => r.contextRevision),
  )
  await page
    .locator('nav button')
    .first()
    .evaluate((el) => el.replaceWith(el.cloneNode(true)))
  assert.ok((await event('matcher.stale')).contextRevision > before[0].contextRevision)
  assert.deepEqual(await call('capture.resolve', { groups }), {
    picks: [],
    unresolved: ['屏蔽点赞和投币'],
    issues: [{ name: '屏蔽点赞和投币', code: 'stale' }],
  })
})

test('播放页的控件按静态标题和区域区分，不把点赞计数或评论按钮当作定位依据', async (t) => {
  const { page, call, pick } = await board(
    t,
    '<div class="video-like" title="点赞（Q）"><span>123</span></div>' +
      '<div class="comment-like" title="点赞（Q）"><span>456</span></div>',
  )
  const picked = await pick('.video-like span')
  const { elements } = await call('capture.discover')
  const actions = elements.filter((el) => el.name === '点赞（Q）')
  assert.equal(actions.length, 2)
  const { picks } = await call('capture.resolve', {
    groups: [{ name: '点赞', ids: [actions[0].id] }],
  })
  assert.equal(picks.length, 1)
  await page
    .locator('span')
    .first()
    .evaluate((span) => (span.textContent = '456'))
  for (const choice of [picked, picks[0]]) {
    assert.doesNotMatch(JSON.stringify(choice.fingerprint), /123|456/)
    assert.equal((await call('matcher.preview', choice)).count, 1)
    const snapshot = await call('capture.snapshot', choice)
    const expected = await page.evaluate(
      (html) =>
        new DOMParser().parseFromString(html, 'text/html').querySelector('.video-like').dataset
          .raId,
      snapshot.html,
    )
    assert.deepEqual(snapshot.expected, [expected])
  }
})

test('发现索引超限时优先保留用户提到的入口，歧义目标和未知编号均不生成规则', async (t) => {
  const { call } = await board(t, '<button>查看</button>'.repeat(310) + '<button>打印发票</button>')
  const { elements, truncated } = await call('capture.discover', { intent: '屏蔽打印发票' })
  assert.equal(truncated, true)
  assert.equal(elements.length, 300)
  const print = elements.find((e) => e.name === '打印发票')
  const first = elements.find((e) => e.name === '查看')
  const { picks, unresolved } = await call('capture.resolve', {
    groups: [
      { name: '打印发票', ids: [print.id] },
      { name: '其中一个', ids: [first.id] },
      { name: '已失效', ids: ['unknown'] },
    ],
  })
  assert.deepEqual(
    picks.map((p) => p.ids),
    [[print.id]],
  )
  assert.deepEqual(unresolved.sort(), ['其中一个', '已失效'].sort())
})

test('同名分组按标题和同行双条件过滤，换序、状态更新和新增行继续生效', async (t) => {
  const section = (name) =>
    '<section><h2>' +
    name +
    '</h2><table><tbody>' +
    [
      ['甲', '员工', '启用'],
      ['乙', '主管', '启用'],
      ['丙', '员工', '停用'],
      ['丁', '员工', '启用'],
    ]
      .map((row) => '<tr><td>' + row.join('</td><td>') + '</td><td><button>移除</button></td></tr>')
      .join('') +
    '</tbody></table></section>'
  const { page, call } = await board(t, section('设计') + section('运营'))
  const { elements } = await call('capture.discover')
  const ids = elements
    .filter((e) => e.name === '移除' && e.region.includes('运营') && /员工\s+启用/.test(e.context))
    .map((e) => e.id)
  assert.equal(ids.length, 2)
  const { picks, unresolved } = await call('capture.resolve', {
    groups: [{ name: '限制移除', ids }],
    intent: '运营组启用的员工',
  })
  assert.deepEqual(unresolved, [])
  assert.equal(picks.length, 1)
  const { fingerprint } = picks[0]
  assert.equal(fingerprint.region.heading.equals, '运营')
  assert.equal(fingerprint.condition.and.length, 1)
  assert.equal((await call('matcher.preview', { fingerprint })).count, 2)
  await page
    .locator('section')
    .last()
    .evaluate((section) => {
      section.parentNode.prepend(section)
      const body = section.querySelector('tbody')
      body.append(body.firstChild.cloneNode(true))
      body.rows[2].cells[2].textContent = '启用'
    })
  assert.equal((await call('matcher.preview', { fingerprint })).count, 4)
})

test('无文字图标按静态路径而非位置识别，快照仅保留安全绘制路径', async (t) => {
  const { page, call } = await board(
    t,
    '<button><svg><path d="M1 1L2 2"/></svg></button>' +
      '<button><svg onload="void 0"><path d="M3 6h18" onclick="void 0"/><use href="#other"/></svg></button>',
  )
  const actions = (await call('capture.discover')).elements.filter((el) => el.role === 'button')
  const { picks, unresolved } = await call('capture.resolve', {
    groups: [{ name: '清除', ids: [actions[1].id] }],
    intent: '清除图标',
  })
  assert.deepEqual(unresolved, [])
  assert.match(picks[0].fingerprint.target.css[0], /path/)
  const snap = await call('capture.snapshot', picks[0])
  assert.match(snap.html, /M3 6h18/)
  assert.doesNotMatch(snap.html, /onload|onclick|use href/)
  await page.evaluate((html) => {
    document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML
    document.body.prepend(document.body.lastChild)
  }, snap.html)
  assert.deepEqual((await call('matcher.preview', picks[0])).actual, snap.expected)
})

test('发现、解析、层级和混合预览跨两层 frame 和两层开放组件工作，证据按请求顺序返回', async (t) => {
  const { call, page } = await setup(t)
  const child = page.frame({ url: deepOrigin + '/inner' })
  await child
    .locator('button')
    .first()
    .evaluate((button) => {
      button.textContent = '内层编辑'
    })
  const { elements } = await call('capture.discover')
  const childButton = elements.find((el) => el.name === '内层编辑')
  const mainButton = elements.find((el) => el.name === '展开')
  assert.ok(childButton && mainButton)
  assert.ok(childButton.rect.y > mainButton.rect.y)
  const { picks, unresolved } = await call('capture.resolve', {
    groups: [
      { name: '内层', ids: [childButton.id] },
      { name: '外层', ids: [mainButton.id] },
    ],
  })
  assert.deepEqual(unresolved, [])
  assert.deepEqual(
    picks.map((p) => p.fingerprint.scope.roots.length),
    [4, 0],
  )
  const layer = await call('capture.layer', { id: picks[0].layerId })
  assert.equal(layer.fingerprint.scope.roots.length, 4)
  const { results } = await call('matcher.previewGroup', {
    fingerprints: picks.map((p) => p.fingerprint),
  })
  assert.deepEqual(
    results.map((r) => r.labels),
    [['内层编辑'], ['展开']],
  )
  assert.notEqual(results[0].documentEpoch, results[1].documentEpoch)
  await page.locator('iframe').evaluate((frame) => (frame.hidden = true))
  assert.ok(!(await call('capture.discover')).elements.some((el) => el.name === '内层编辑'))
})

test('长期策略按父级优先、同级最严格合并，撤销后恢复，点选不能绕过', async (t) => {
  const { page, relay, call, event } = await setup(t)
  const parent = guard('parent', 'section', 'transparent')
  const child = guard('child', 'article:first-child button', 'overlay')
  const weak = { ...child, id: 'weak', mask: 'blur' }
  const apply = (targets) => call('policy.apply', { targets })
  const first = page.locator('article button').first()
  await apply([parent, child, weak])
  await latest(relay, ['parent'])
  assert.equal((await masks(page)).length, 0)
  await call('capture.pick')
  await first.click()
  await event('matcher.blocked')
  await call('capture.cancel')
  assert.equal(await relay.evaluate(() => messages.some((m) => m.type === 'capture.picked')), false)
  await apply([child, weak])
  await latest(relay, ['child', 'weak'])
  const strong = await masks(page)
  assert.equal(strong.length, 1)
  assert.match(strong[0], /background: rgb\(229, 234, 243\)/)
  await apply([weak])
  await latest(relay, ['weak'])
  assert.match((await masks(page))[0], /backdrop-filter: blur/)
  await call('matcher.clear')
  await first.click()
  await first.focus()
  await page.keyboard.press('Enter')
  await page.locator('article button').last().click()
  assert.deepEqual(await page.evaluate(() => events), ['B'])
  await apply([])
  await latest(relay, [])
  await first.click()
  assert.deepEqual(await page.evaluate(() => events), ['B', 'A'])
  assert.deepEqual(await masks(page), [])
})

test('SPA 高频变化和重复应用只绘制一个遮罩，URL 变化后按宿主新规则立即启停', async (t) => {
  const { page, relay, call } = await setup(t)
  const entry = guard('edit', 'article:first-child button', 'blur')
  entry.fingerprint.scope.pathPrefix = '/captured-at/other-item'
  await call('policy.apply', { targets: [entry], url: page.url() })
  await latest(relay, ['edit'])
  await page.evaluate(() => {
    const button = document.querySelector('article button')
    for (let i = 0; i < 100; i++) button.className = 'batch' + i
  })
  for (let i = 0; i < 4; i++) await call('policy.apply', { targets: [entry], url: page.url() })
  const active = await masks(page)
  assert.equal(active.length, 1)
  assert.match(active[0], /backdrop-filter: blur/)
  await page.evaluate(() => history.pushState(null, '', '/elsewhere?a=2#/tab'))
  await call('policy.apply', { targets: [], url: page.url() })
  await latest(relay, [])
  await page.locator('article button').first().click()
  assert.deepEqual(await page.evaluate(() => events), ['A'])
  await page.evaluate(() => history.pushState(null, '', '/different/item?a=2#/tab'))
  await call('policy.apply', { targets: [entry], url: page.url() })
  await latest(relay, ['edit'])
  await page.locator('article button').first().click()
  assert.deepEqual(await page.evaluate(() => events), ['A'])
})

test('长期策略随悬浮面板开合更新遮罩，重复展开仍拦截点击', async (t) => {
  const { page, pick, call, relay } = await board(t, popupBoard)
  const trigger = page.locator('#upload-trigger')
  await trigger.hover()
  const { fingerprint } = await pick('#submit-entry')
  await page.mouse.move(700, 400)
  await call('policy.apply', { targets: [{ ...guard('popup-link', 'a'), fingerprint }] })
  await latest(relay, [])
  for (let i = 0; i < 2; i++) {
    await trigger.hover()
    await latest(relay, ['popup-link'])
    assert.equal((await masks(page)).length, 1)
    await page.locator('#submit-entry').click()
    assert.equal(page.url(), topOrigin + '/')
    await page.mouse.move(700, 400)
    await latest(relay, [])
    assert.deepEqual(await masks(page), [])
  }
})

test('延迟加载的目标命中后立即屏蔽，失去匹配时解除屏蔽', async (t) => {
  const { page, relay, call } = await setup(t)
  const late = guard('late', '.delayed')
  const button = page.locator('aside button')
  await call('policy.apply', { targets: [late] })
  await latest(relay, [])
  await button.evaluate((node) => node.classList.add('delayed'))
  await latest(relay, ['late'])
  assert.equal((await masks(page)).length, 1)
  await button.click()
  assert.deepEqual(await page.evaluate(() => events), [])
  await button.evaluate((node) => node.classList.remove('delayed'))
  await latest(relay, [])
  assert.deepEqual(await masks(page), [])
  await button.click()
  assert.deepEqual(await page.evaluate(() => events), ['address'])
})

test('顶层策略跨两个 iframe 和两个 Shadow 根命中，父级屏蔽和重建子文档均可恢复', async (t) => {
  const { page, peers, call, event, relay } = await setup(t)
  const peer = peers.find((p) => p.url.startsWith(deepOrigin))
  const deepPage = page.frame({ url: deepOrigin + '/inner' })
  await call('capture.pick', {}, peer)
  const button = deepPage.locator('article button').first()
  await button.click()
  const picked = await event('capture.picked')
  const sub = { ...guard('nested', 'button', 'transparent'), fingerprint: picked.fingerprint }
  let url = page.url()
  const apply = (targets) => call('policy.apply', { targets, url })
  await apply([sub])
  await latest(relay, ['nested'])
  await button.click()
  assert.equal(await deepPage.evaluate(() => total), 0)
  await apply([guard('cover', 'iframe'), sub])
  await latest(relay, ['cover'])
  await deepPage.locator('article button').last().click()
  assert.equal(await deepPage.evaluate(() => total), 0)
  await apply([sub])
  await latest(relay, ['nested'])
  const start = await relay.evaluate(() => messages.length)
  await deepPage.evaluate(() => location.reload())
  await relay.waitForFunction(
    (start) =>
      messages.slice(start).some((m) => m.kind === 'hello') &&
      messages
        .slice(start)
        .some((m) => m.type === 'policy.status' && m.payload.ids.includes('nested')),
    start,
  )
  await latest(relay, ['nested'])
  await button.click()
  assert.equal(await deepPage.evaluate(() => total), 0)
  await apply([])
  await latest(relay, [])
  await button.click()
  assert.equal(await deepPage.evaluate(() => total), 1)
})

test('无业务键表格的每行候选支持按位置和按库存过滤，库存变化实时调整', async (t) => {
  const html =
    '<table><tbody>' +
    [5, 12, 0]
      .map(
        (n) =>
          '<tr><td class="stock">' +
          n +
          '</td><td><button data-op="remove">删除</button></td></tr>',
      )
      .join('') +
    '</tbody></table>'
  const { page, pick, call, relay } = await board(t, html)
  const picked = await pick('button')
  const candidate = picked.candidates.find((c) => c.fingerprint.target.cardinality === 'onePerUnit')
  assert.ok(candidate)
  const base = candidate.fingerprint
  const positioned = { ...base, mode: 'position', position: 2 }
  const conditioned = {
    ...base,
    mode: 'condition',
    condition: { css: '.stock', op: 'lt', value: '10' },
  }
  const expected = await call('capture.snapshot', { fingerprint: positioned })
  assert.equal(expected.expected.length, 1)
  assert.equal((await call('matcher.preview', { fingerprint: conditioned })).count, 2)
  await call('policy.apply', {
    targets: [{ ...guard('in-stock', 'button'), fingerprint: conditioned }],
  })
  await latest(relay, ['in-stock'])
  const buttons = page.locator('button')
  await buttons.first().click()
  await buttons.nth(1).click()
  await buttons.last().click()
  assert.deepEqual(await page.evaluate(() => events), ['remove'])
  await page
    .locator('.stock')
    .nth(1)
    .evaluate((node) => (node.textContent = '9'))
  await buttons.nth(1).click()
  assert.deepEqual(await page.evaluate(() => events), ['remove'])
  await call('policy.apply', { targets: [] })
  await page.evaluate((html) => {
    const frozen = new DOMParser().parseFromString(html, 'text/html')
    document.body.replaceChildren(...frozen.body.childNodes)
  }, expected.html)
  assert.deepEqual(
    (await call('matcher.preview', { fingerprint: positioned })).actual,
    expected.expected,
  )
})

test('SPA 切换后，原有跨域子文档采集的顶层作用域与当前网址一致', async (t) => {
  const { page, peers, relay, call, event } = await setup(t)
  const peer = peers.find((p) => p.url.startsWith(deepOrigin))
  const frame = page.frame({ url: deepOrigin + '/inner' })
  await page.evaluate(() => history.replaceState(null, '', '/product/new?id=123#tab'))
  await call('policy.apply', { targets: [], url: page.url() })
  await latest(relay, [])
  await call('capture.pick', {}, peer)
  await frame.locator('article button').first().click()
  const { fingerprint } = await event('capture.picked')
  assert.equal(fingerprint.scope.pathPrefix, '/product/new')
  assert.equal((await call('matcher.preview', { fingerprint })).count, 1)
})

test('同尺寸包装和真实容器可直接点选，仍能从层级选回图片和按钮', async (t) => {
  const { pick, call } = await board(
    t,
    '<section id="box" style="display:inline-block;border:1px solid"><button id="open" style="display:block;padding:0;border:0"><img width="120" height="60" style="display:block" alt="查看"></button><i hidden></i></section>' +
      '<div id="area" style="width:200px;padding:20px"><button>提交</button></div>',
  )
  const result = await pick('img')
  assert.equal(result.layerId, result.layers.at(-1).id)
  assert.ok(result.layers[0].name.startsWith('img'))
  for (const layer of result.layers) {
    const pick = await call('capture.layer', { id: layer.id })
    assert.equal((await call('matcher.preview', pick)).count, 1)
    assert.deepEqual(pick.layers, result.layers)
  }
  const area = await pick('#area', { position: { x: 5, y: 5 } })
  assert.equal(area.clarification.kind, 'region')
  assert.deepEqual(area.fingerprint.target.css, ['#area'])
})

test('当前草稿与点选参照在各自文档中重新发现，跨层偏移去重，参照失效时停止解析', async (t) => {
  const { page, call, request } = await setup(t)
  const deepPage = page.frame({ url: deepOrigin + '/inner' })
  await deepPage
    .locator('article button')
    .first()
    .evaluate((el) => (el.textContent = '内层按钮'))
  const before = await call('capture.discover')
  const active = before.elements.find((el) => el.name === '展开')
  const other = before.elements.find((el) => el.name === '内层按钮')
  const groups = [
    { name: '外部', ids: [active.id] },
    { name: '内部', ids: [other.id] },
  ]
  const [outer, inner] = (await call('capture.resolve', { groups })).picks
  const next = () => call('capture.discover', { id: outer.layerId, referenceId: inner.layerId })
  const { selection, reference, elements } = await next()
  assert.equal(selection.name, '展开')
  assert.equal(reference.name, '内层按钮')
  assert.deepEqual(reference.rect, other.rect)
  assert.deepEqual(reference.rect, elements.find((e) => e.id === reference.id).rect)
  const resolve = () =>
    request('capture.resolve', {
      referenceId: inner.layerId,
      groups: [{ name: '从参照选中', ids: [reference.id] }],
    })
  assert.equal((await resolve()).value.picks.length, 1)
  await deepPage
    .locator('article button')
    .first()
    .evaluate((el) => el.replaceWith(el.cloneNode(true)))
  assert.equal((await next()).reference, undefined)
  assert.equal((await resolve()).error, 'STALE_REFERENCE')
})

test('表格每行同一操作可以合为一条，前两行严格按用户数量与本轮编号核实', async (t) => {
  const row = (key) =>
    '<tr data-key="' +
    key +
    '"><td>' +
    key +
    '</td><td><button class="edit">编辑</button><button>其他</button></td></tr>'
  const { page, call } = await board(
    t,
    '<aside><button>编辑</button></aside><table id="orders"><tbody>' +
      ['甲', '乙', '丙'].map(row).join('') +
      '</tbody></table>',
  )
  const { elements } = await call('capture.discover')
  const ids = elements
    .filter((e) => e.name === '编辑' && /[甲乙丙]/.test(e.context))
    .map((e) => e.id)
  assert.equal(ids.length, 3)
  const resolve = (ids, intent) =>
    call('capture.resolve', { groups: [{ name: '编辑操作', ids }], intent })
  const all = await resolve(ids, '所有的行的这个操作')
  assert.equal((await resolve(ids.slice(0, 1), '所有的行')).picks.length, 0)
  assert.equal(all.picks.length, 1)
  assert.equal(all.picks[0].fingerprint.target.cardinality, 'onePerUnit')
  const prefix = '只要前两行的编辑按钮'
  for (const group of [ids, ids.slice(0, 1), ids.slice(1)]) {
    assert.equal((await resolve(group, prefix)).picks.length, 0)
  }
  const first = await resolve(ids.slice(0, 2), prefix)
  assert.equal(first.picks.length, 1, JSON.stringify(first))
  assert.equal(first.picks[0].fingerprint.target.take, 2)
  assert.equal(first.picks[0].fingerprint.target.cardinality, 'onePerUnit')
  const preview = async (pick) => call('matcher.preview', pick)
  assert.equal((await preview(first.picks[0])).count, 2)
  await page
    .locator('tbody')
    .evaluate((list, row) => list.insertAdjacentHTML('afterbegin', row), row('丁'))
  assert.equal((await preview(all.picks[0])).count, 4)
  assert.equal((await preview(first.picks[0])).count, 2)
  await page.locator('tbody').evaluate((list) => list.replaceChildren(list.firstElementChild))
  assert.notEqual((await preview(first.picks[0])).decision, 'matched')
})

test('前 N 同类链接锁定到列表内，成员顺序变化后仍只取最前 N 个', async (t) => {
  const { page, call } = await board(
    t,
    '<nav><a href="/other">列表外</a></nav><ul id="news">' +
      ['甲', '乙', '丙']
        .map((name, i) => '<li><a class="headline" href="/news/' + i + '">' + name + '</a></li>')
        .join('') +
      '</ul>',
  )
  const { elements } = await call('capture.discover')
  const ids = elements
    .filter((e) => e.role === 'link' && ['甲', '乙'].includes(e.name))
    .map((e) => e.id)
  const result = await call('capture.resolve', {
    groups: [{ name: '头两条新闻', ids }],
    intent: '屏蔽列表前2个标题链接',
  })
  assert.equal(result.picks.length, 1)
  const [pick] = result.picks
  assert.equal(pick.fingerprint.target.take, 2)
  assert.deepEqual((await call('matcher.preview', pick)).items, ['甲', '乙'])
  await page.locator('ul').evaluate((list) => list.prepend(list.lastElementChild))
  assert.deepEqual((await call('matcher.preview', pick)).items, ['丙', '甲'])
})

test('前 N 行与字段条件不能同时表达时拒绝扩大为无条件屏蔽', async (t) => {
  const { page, call } = await board(
    t,
    '<table id="orders"><tbody>' +
      ['已启用', '已启用', '已停用']
        .map(
          (value) => '<tr><td>' + value + '</td><td><button class="edit">编辑</button></td></tr>',
        )
        .join('') +
      '</tbody></table>',
  )
  const { elements } = await call('capture.discover')
  const ids = elements
    .filter((item) => item.name === '编辑')
    .slice(0, 2)
    .map((item) => item.id)
  const resolve = (intent) => call('capture.resolve', { intent, groups: [{ name: '编辑', ids }] })
  const mixed = await resolve('屏蔽前两行中状态为已启用的编辑按钮')
  assert.deepEqual(mixed.picks, [])
  assert.equal(mixed.issues[0].code, 'unverified')
  const prefix = (await resolve('屏蔽前两行的编辑按钮')).picks[0]
  assert.equal(prefix.fingerprint.target.take, 2)
  const filtered = (await resolve('屏蔽状态为已启用的编辑按钮')).picks[0]
  assert.equal(filtered.fingerprint.condition.value, '已启用')
  await page
    .locator('td')
    .first()
    .evaluate((el) => (el.textContent = '已停用'))
  assert.equal((await call('matcher.preview', filtered)).count, 1)
  assert.equal((await call('matcher.preview', prefix)).count, 2)
})

test('语义强调/标题/列表项包裹链接时不降级链接，标题内自定义动作按钮不被 h1 劫持', async (t) => {
  const { pick, call } = await board(
    t,
    `<main>
      <p><b><a id="wiki-link" href="/wiki/calc">电子计算器</a></b></p>
      <ul aria-label="Issues"><li><h3><a data-testid="issue-title" href="/issues/1">Issue 1</a></h3></li></ul>
      <h1 style="display:flex;justify-content:space-between;width:800px;height:42px;align-items:center">
        <span>1-16 of 1,000 results</span>
        <span class="a-button a-button-dropdown">
          <span class="a-button-text" data-action="a-dropdown-button" role="button" tabindex="0">
            <span>Sort by:</span><span class="a-dropdown-prompt">Featured</span>
          </span>
        </span>
      </h1>
    </main>`,
  )
  const wiki = await pick('#wiki-link')
  assert.match(wiki.layers.find((layer) => layer.id === wiki.layerId).name, /^链接 · /)
  assert.equal((await call('matcher.preview', wiki)).count, 1)

  const issue = await pick('[data-testid="issue-title"]')
  assert.match(issue.layers.find((layer) => layer.id === issue.layerId).name, /^链接 · /)
  assert.equal((await call('matcher.preview', issue)).count, 1)

  const sort = await pick('.a-dropdown-prompt')
  const sortLayer = sort.layers.find((layer) => layer.id === sort.layerId).name
  assert.doesNotMatch(sortLayer, /^标题 · /)
  assert.equal((await call('matcher.preview', sort)).count, 1)
})

test('纵向重复列表支持“最前面的N条”和“所有标题”动态合并（含 data-testid、a>h2、data-* 卡片容器）', async (t) => {
  const { page, call } = await board(
    t,
    `<main>
      <ul aria-label="Issues">
        ${Array.from(
          { length: 10 },
          (_, i) =>
            '<li><h3><a data-testid="issue-listitem-title-link" class="anchor__PSAOdR" href="/org/repo/issues/' +
            (i + 1) +
            '">Issue ' +
            (i + 1) +
            '</a></h3><a href="/users/u' +
            i +
            '">author' +
            i +
            '</a><a href="/labels/bug">bug</a></li>',
        ).join('')}
      </ul>
      <div data-component-type="s-search-results">
        <a class="banner" href="/promo">Promo Banner</a>
        ${Array.from(
          { length: 4 },
          (_, i) =>
            '<div data-component-type="s-search-result"><a class="a-link-normal" href="/dp/P' +
            (i + 1) +
            '"><h2>USB-C Cable ' +
            (i + 1) +
            '</h2></a><a class="a-link-normal" href="/dp/P' +
            (i + 1) +
            '#price">$9.99</a></div>',
        ).join('')}
      </div>
    </main>`,
  )
  const { elements } = await call('capture.discover')
  const issueLinks = elements.filter((e) => e.role === 'link' && /^Issue \d+$/.test(e.name))
  // 1) GitHub 风格：“最前面的三条” -> 单条 take: 3 动态规则，仅命中标题链接且排序后仍取前 3
  const top3 = await call('capture.resolve', {
    intent: '屏蔽最前面的三条 Issue 标题链接，不要选作者和标签',
    groups: [{ name: '前三条 Issue 标题', ids: issueLinks.slice(0, 3).map((e) => e.id) }],
  })
  assert.equal(top3.picks.length, 1)
  assert.equal(top3.picks[0].fingerprint.target.take, 3)

  // 2) GitHub 风格：提供全部可见标题编号，合并为单条动态 many 规则，后续新增行自动受控（0 条作者/标签）
  const allIssues = await call('capture.resolve', {
    intent: '屏蔽这个 Issue 列表中所有标题链接',
    groups: [{ name: '所有 Issue 标题', ids: issueLinks.map((e) => e.id) }],
  })
  assert.equal(allIssues.picks.length, 1)
  assert.equal(allIssues.picks[0].fingerprint.target.take, undefined)

  // 3) Amazon 风格：a > h2 + data-component-type="s-search-result"，“最前面的两个” -> 单条 take: 2，排除价格链接与横幅
  const productLinks = elements.filter((e) => e.role === 'link' && /^USB-C Cable \d+$/.test(e.name))
  const top2Products = await call('capture.resolve', {
    intent: '只屏蔽最前面的两个商品标题链接，不要影响价格和横幅广告',
    groups: [{ name: '前两个商品标题', ids: productLinks.slice(0, 2).map((e) => e.id) }],
  })
  assert.equal(top2Products.picks.length, 1)
  assert.equal(top2Products.picks[0].fingerprint.target.take, 2)

  // 4) 依次验证三条动态规则的实时预览命中与排序稳定性
  assert.deepEqual((await call('matcher.preview', top3.picks[0])).items, [
    'Issue 1',
    'Issue 2',
    'Issue 3',
  ])
  await page.locator('ul[aria-label="Issues"]').evaluate((ul) => ul.prepend(ul.lastElementChild))
  assert.deepEqual((await call('matcher.preview', top3.picks[0])).items, [
    'Issue 10',
    'Issue 1',
    'Issue 2',
  ])
  assert.equal((await call('matcher.preview', allIssues.picks[0])).count, 10)
  assert.deepEqual((await call('matcher.preview', top2Products.picks[0])).items, [
    'USB-C Cable 1',
    'USB-C Cable 2',
  ])
})

test('边界安全反例：不得把排除语义扩成全列表、不得把 BEM 作者混入标题、不得绕过敏感额外节点', async (t) => {
  const issueMarkup =
    '<main><ul aria-label="Issues">' +
    Array.from(
      { length: 8 },
      (_, i) =>
        '<li><h3><a data-testid="issue-title" class="issue-title" href="/issues/' +
        (i + 1) +
        '">Issue ' +
        (i + 1) +
        '</a></h3><a href="/users/u' +
        i +
        '">Author ' +
        i +
        '</a></li>',
    ).join('') +
    '</ul></main>'
  const ctx1 = await board(t, issueMarkup)
  const d1 = await ctx1.call('capture.discover')
  const subIds = ['Issue 2', 'Issue 4'].map(
    (name) => d1.elements.find((e) => e.role === 'link' && e.name === name).id,
  )
  const r1 = await ctx1.call('capture.resolve', {
    intent: '只屏蔽第二、第四条 Issue 标题，其余所有标题都保留',
    groups: [{ name: '指定两条标题', ids: subIds }],
  })
  const items1 = []
  for (const pick of r1.picks) {
    items1.push(...(await ctx1.call('matcher.preview', pick)).items)
  }
  assert.ok(
    items1.length === 0 ||
      (items1.length === 2 && items1.every((item) => ['Issue 2', 'Issue 4'].includes(item))),
  )

  const bemMarkup =
    '<main><ul aria-label="商品列表">' +
    Array.from(
      { length: 4 },
      (_, i) =>
        '<li><a class="item__title" href="/p/' +
        (i + 1) +
        '">商品 ' +
        (i + 1) +
        '</a> <a class="item__author" href="/u/' +
        (i + 1) +
        '">作者 ' +
        (i + 1) +
        '</a></li>',
    ).join('') +
    '</ul></main>'
  const ctx2 = await board(t, bemMarkup)
  const d2 = await ctx2.call('capture.discover')
  const bemIds = ['商品 1', '商品 2', '商品 3', '商品 4'].map(
    (name) => d2.elements.find((e) => e.role === 'link' && e.name === name).id,
  )
  const r2 = await ctx2.call('capture.resolve', {
    intent: '只选择所有商品标题链接，不要作者链接',
    groups: [{ name: '所有商品标题', ids: bemIds }],
  })
  assert.equal(r2.picks.length, 1)
  const preview2 = await ctx2.call('matcher.preview', r2.picks[0])
  assert.equal(preview2.count, 4)
  assert.ok(!preview2.items.some((item) => item.includes('作者')))

  const sensitiveMarkup =
    '<main><ul aria-label="Documents">' +
    '<li><a data-testid="document-title" href="/doc/1">文档 1</a></li>' +
    '<li><a data-testid="document-title" href="/doc/2">文档 2</a></li>' +
    '<li><a data-testid="document-title" href="/doc/3" aria-label="password">设置</a></li>' +
    '</ul></main>'
  const ctx3 = await board(t, sensitiveMarkup)
  const d3 = await ctx3.call('capture.discover')
  const docIds = ['文档 1', '文档 2'].map(
    (name) => d3.elements.find((e) => e.role === 'link' && e.name === name).id,
  )
  const r3 = await ctx3.call('capture.resolve', {
    intent: '屏蔽所有文档的标题链接，保留设置',
    groups: [{ name: '文档标题', ids: docIds }],
  })
  const items3 = []
  for (const pick of r3.picks) {
    items3.push(...(await ctx3.call('matcher.preview', pick)).items)
  }
  assert.ok(items3.length <= 2 && !items3.some((item) => /设置|脱敏/.test(item)))
})

test('边界正例与控件保护：逐项唯一 data-testid 不拆散分组、独立 switch 不被组合框吞并、current-password 仍拦截、显式 nav 浮层留证据', async (t) => {
  const makeList = (uniqueLink, uniqueRow) =>
    '<main><ul aria-label="Issues">' +
    Array.from(
      { length: 6 },
      (_, i) =>
        '<li' +
        (uniqueRow ? ' data-testid="issue-row-' + (i + 1) + '"' : '') +
        '><h3><a data-testid="issue-title' +
        (uniqueLink ? '-' + (i + 1) : '') +
        '" class="issue-title" href="/issues/' +
        (i + 1) +
        '">Issue ' +
        (i + 1) +
        '</a></h3><a href="/users/u' +
        i +
        '">Author ' +
        i +
        '</a></li>',
    ).join('') +
    '</ul></main>'

  for (const [uniqueLink, uniqueRow] of [
    [true, false],
    [false, true],
  ]) {
    const ctx = await board(t, makeList(uniqueLink, uniqueRow))
    const { elements } = await ctx.call('capture.discover')
    const ids = ['Issue 1', 'Issue 2', 'Issue 3'].map(
      (name) => elements.find((e) => e.role === 'link' && e.name === name).id,
    )
    const res = await ctx.call('capture.resolve', {
      intent: '只屏蔽列表前三条 Issue 标题链接',
      groups: [{ name: '前三条 Issue 标题', ids }],
    })
    assert.equal(res.picks.length, 1)
    assert.equal(res.picks[0].fingerprint.target.take, 3)
    assert.deepEqual((await ctx.call('matcher.preview', res.picks[0])).items, [
      'Issue 1',
      'Issue 2',
      'Issue 3',
    ])
  }

  // 紧凑工具栏中点击独立 switch，不得被合并到旁边的 combobox 或整条工具栏
  const toolbarCtx = await board(
    t,
    '<main><div id="toolbar" style="display:flex;align-items:center;width:350px;height:48px;gap:16px">' +
      '<div id="combo" style="display:flex;width:160px;height:32px"><input role="combobox" aria-expanded="false" aria-label="搜索项目" style="width:110px"><span>▼</span></div>' +
      '<span id="switch" role="switch" tabindex="0" aria-checked="false">自动应用</span></div></main>',
  )
  const sw = await toolbarCtx.pick('#switch')
  const swSnap = await toolbarCtx.call('capture.snapshot', { fingerprint: sw.fingerprint })
  const swHasCombo = await toolbarCtx.page.evaluate(({ html, expected }) => {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const hit = [...doc.querySelectorAll('[data-ra-id]')].filter((el) =>
      expected.includes(el.getAttribute('data-ra-id')),
    )
    return {
      count: hit.length,
      id: hit[0]?.id,
      hasCombo: !!hit[0]?.querySelector('[role=combobox]'),
    }
  }, swSnap)
  assert.deepEqual(swHasCombo, { count: 1, id: 'switch', hasCombo: false })

  // 非密码类型但明确 autocomplete="current-password" 的组合框仍须敏感保护拦截
  const pwCtx = await board(
    t,
    '<main><div style="width:180px;height:36px"><input id="access" type="text" role="combobox" autocomplete="current-password" placeholder="Access phrase" style="width:150px;height:28px"></div></main>',
  )
  const pwDisc = await pwCtx.call('capture.discover')
  assert.equal(pwDisc.elements.filter((e) => e.name?.includes('Access phrase')).length, 0)
  await pwCtx.call('capture.pick')
  const pwStart = await pwCtx.relay.evaluate(() => messages.length)
  await pwCtx.page.locator('#access').click()
  const pwEvent = await (
    await pwCtx.relay.waitForFunction(
      (start) =>
        messages
          .slice(start)
          .find((m) => m.type === 'capture.picked' || m.type === 'capture.error'),
      pwStart,
    )
  ).jsonValue()
  assert.equal(pwEvent.type, 'capture.error')
  assert.equal(pwEvent.payload.reason, 'SENSITIVE_CONTROL')

  // 显式 aria-controls 指向的 <nav role="menu"> 浮层仍应保留展开证据与 popup 关系
  const navPopupCtx = await board(
    t,
    '<style>.h{position:relative;display:inline-block}#menu{display:none;position:absolute;z-index:10;top:25px;left:0;width:180px;height:95px;padding:10px;background:white;border:1px solid}.h:hover #menu{display:block}</style>' +
      '<main><div class="h"><button id="trigger" aria-haspopup="menu" aria-controls="menu">更多</button><nav id="menu" role="menu"><a id="option" role="menuitem" href="/manage">管理</a></nav></div></main>',
  )
  await navPopupCtx.page.locator('#trigger').hover()
  const navPick = await navPopupCtx.pick('#option')
  assert.ok(navPick.evidenceId)
  assert.equal(navPick.fingerprint.target.popup?.relation, 'idref')
})

test('动态运行时防误屏蔽：哈希类、通用类(.link)与通用data-testid叠加语义类时，运行期新增作者均不被拦截', async (t) => {
  const variants = [
    {
      titleAttrs: 'class="Title__aBcDe product-title"',
      authorAttrs: { className: 'Author__xYzAb product-author' },
    },
    {
      titleAttrs: (i) =>
        i % 2 === 0 ? 'class="link product-title"' : 'class="product-title link"',
      authorAttrs: { className: 'link product-author' },
    },
    {
      titleAttrs: 'data-testid="row-link" class="product-title"',
      authorAttrs: { className: 'product-author', testid: 'row-link' },
    },
  ]
  for (const variant of variants) {
    const ctx = await board(
      t,
      '<main><ul id="results">' +
        Array.from(
          { length: 3 },
          (_, i) =>
            '<li><a ' +
            (typeof variant.titleAttrs === 'function'
              ? variant.titleAttrs(i)
              : variant.titleAttrs) +
            ' href="/p/' +
            (i + 1) +
            '">标题 ' +
            (i + 1) +
            '</a></li>',
        ).join('') +
        '</ul></main>',
    )
    const { elements } = await ctx.call('capture.discover')
    const ids = ['标题 1', '标题 2', '标题 3'].map(
      (name) => elements.find((e) => e.role === 'link' && e.name === name).id,
    )
    const resolved = await ctx.call('capture.resolve', {
      intent: '屏蔽所有商品标题链接',
      groups: [{ name: '商品标题', ids }],
    })
    assert.equal(resolved.picks.length, 1)
    const fp = resolved.picks[0].fingerprint
    await ctx.page.evaluate(() => {
      window.observedClicks = []
      document.addEventListener('click', (e) => {
        const a = e.target.closest('a')
        if (a) {
          window.observedClicks.push(a.textContent)
          e.preventDefault()
        }
      })
    })
    await ctx.call('policy.apply', {
      targets: [
        { id: 'title-rule', revision: 1, enabled: true, mask: 'transparent', fingerprint: fp },
      ],
      url: ctx.page.url(),
    })
    await ctx.relay.waitForFunction(() =>
      messages.some((m) => m.type === 'policy.status' && m.payload.ids.includes('title-rule')),
    )
    await ctx.page.locator('#results').evaluate((ul, spec) => {
      ;[...ul.children].forEach((li, i) => {
        const a = document.createElement('a')
        a.className = spec.className
        if (spec.testid) a.setAttribute('data-testid', spec.testid)
        a.href = '/u/' + (i + 1)
        a.textContent = '作者 ' + (i + 1)
        li.append(' ', a)
      })
    }, variant.authorAttrs)
    await ctx.page.waitForTimeout(200)
    const preview = await ctx.call('matcher.preview', { fingerprint: fp })
    assert.equal(preview.count, 3)
    assert.ok(!preview.items.some((s) => s.includes('作者')))
    const blockedBefore = await ctx.relay.evaluate(
      () => messages.filter((m) => m.type === 'matcher.blocked').length,
    )
    await ctx.page.locator('.product-author').first().click()
    await ctx.page.waitForTimeout(150)
    const blockedAfter = await ctx.relay.evaluate(
      () => messages.filter((m) => m.type === 'matcher.blocked').length,
    )
    assert.equal(blockedAfter, blockedBefore)
    const delivered = await ctx.page.evaluate(() => window.observedClicks.slice())
    assert.ok(delivered.includes('作者 1'))
  }
})

test('随机 UUID 行键过滤与行内同 ASIN 子容器隔离：刷新换号仍命中、前 N 跳过横幅且不受动态 UUID 占位行挤出', async (t) => {
  const ctx = await board(
    t,
    `<main><div class="s-main-slot">
      <div class="s-result-item" data-uuid="11111111-1111-4111-8111-111111111111" data-asin=""><span>Results Header</span></div>
      <div class="s-result-item" data-component-type="s-search-result" data-uuid="c308ddb6-855c-4d02-b41b-d15364af3723" data-asin="B088NRLMPV">
        <a class="a-link-normal s-line-clamp-3" href="/Anker-Cable/dp/B088NRLMPV/ref=sr_1_1"><h2>Anker USB C Cable</h2></a>
        <a class="a-link-normal" href="/Anker-Cable/dp/B088NRLMPV/ref=sr_1_1#price">$9.99</a>
        <div class="puis-atcb-add-container" data-asin="B088NRLMPV"><button>Add to cart</button></div>
      </div>
      <div class="s-result-item" data-component-type="s-search-result" data-uuid="22222222-2222-4222-8222-222222222222" data-asin="B0CG1LGWR6">
        <a class="a-link-normal s-line-clamp-3" href="/LISEN-Cable/dp/B0CG1LGWR6/ref=sr_1_2"><h2>LISEN USB C Cable</h2></a>
        <a class="a-link-normal" href="/LISEN-Cable/dp/B0CG1LGWR6/ref=sr_1_2#price">$12.99</a>
        <div class="puis-atcb-add-container" data-asin="B0CG1LGWR6"><button>Add to cart</button></div>
      </div>
      <div class="s-result-item" data-component-type="s-search-result" data-uuid="33333333-3333-4333-8333-333333333333" data-asin="B099THIRD">
        <a class="a-link-normal s-line-clamp-3" href="/Third-Cable/dp/B099THIRD/ref=sr_1_3"><h2>Third USB C Cable</h2></a>
        <div class="puis-atcb-add-container" data-asin="B099THIRD"><button>Add to cart</button></div>
      </div>
    </div></main>`,
  )
  // 1) 前两个商品标题不受首部空 data-asin 横幅与卡片内部同 ASIN 加购子容器干扰
  const { elements } = await ctx.call('capture.discover')
  const ids = ['Anker USB C Cable', 'LISEN USB C Cable'].map(
    (name) => elements.find((e) => e.role === 'link' && e.name === name).id,
  )
  const top2 = await ctx.call('capture.resolve', {
    intent: '只屏蔽搜索结果列表中最前面的两个商品标题链接，不包括价格与封面。',
    groups: [{ name: '前两个商品标题', ids }],
  })
  assert.equal(top2.picks.length, 1)
  assert.equal(top2.picks[0].fingerprint.target.take, 2)
  assert.equal(top2.picks[0].fingerprint.units?.unitKey, 'data-asin')
  assert.match(top2.picks[0].fingerprint.units?.css ?? '', /data-component-type="s-search-result"/)

  // 2) 单项点选不能把 data-uuid 写进指纹，换新 UUID（模拟页面重载）后仍 1/1 命中
  const picked = await ctx.pick(
    '[data-component-type="s-search-result"][data-asin="B088NRLMPV"] a h2',
  )
  assert.doesNotMatch(JSON.stringify(picked.fingerprint), /data-uuid|c308ddb6/)
  await ctx.page.evaluate(() => {
    for (const el of document.querySelectorAll('[data-uuid]')) {
      el.setAttribute(
        'data-uuid',
        'd496f8e3-4e40-4f94-84fb-' + Math.random().toString(16).slice(2, 14).padEnd(12, '0'),
      )
    }
  })
  const reloaded = await ctx.call('matcher.preview', picked)
  assert.equal(reloaded.decision, 'matched')
  assert.equal(reloaded.count, 1)
  const top2Preview = await ctx.call('matcher.preview', top2.picks[0])
  assert.deepEqual(top2Preview.items, ['B088NRLMPV', 'B0CG1LGWR6'])
  assert.deepEqual(top2Preview.labels, ['Anker USB C Cable', 'LISEN USB C Cable'])

  // 3) 动态插入非商品占位横幅（带 data-uuid、无 s-search-result）后，前 2 项商品仍保持不变
  await ctx.page
    .locator('.s-main-slot')
    .evaluate((slot) =>
      slot.insertAdjacentHTML(
        'afterbegin',
        '<div class="s-result-item" data-uuid="a9dc8705-5b75-4f29-a63d-723a722b30c8" data-asin=""><a class="a-link-normal" href="/promo"><span>Sponsored Banner</span></a></div>',
      ),
    )
  const afterBanner = await ctx.call('matcher.preview', top2.picks[0])
  assert.equal(afterBanner.decision, 'matched')
  assert.deepEqual(afterBanner.items, ['B088NRLMPV', 'B0CG1LGWR6'])
  assert.deepEqual(afterBanner.labels, ['Anker USB C Cable', 'LISEN USB C Cable'])
})

test('结构边界：消除双重祖先约束（#firstHeading/平铺h3）、嵌套行包装、跨列表重复testid与aria-hidden下拉包装', async (t) => {
  // 1) Wikipedia 风格 h1#firstHeading 内小编辑链接不再拼出 #firstHeading h1 a
  const wikiCtx = await board(
    t,
    '<main><header><h1 id="firstHeading">电子计算机<span class="mw-editsection"><a href="/w/index.php?title=Computer&amp;action=edit&amp;section=0" title="编辑首段">编辑</a></span></h1></header>' +
      '<nav><a href="/w/index.php?title=Computer&amp;action=edit" title="编辑该页面">编辑</a></nav>' +
      '<section><h2>发展历史<span class="mw-editsection"><a href="/w/index.php?title=Computer&amp;action=edit&amp;section=1" title="编辑章节">编辑</a></span></h2></section></main>',
  )
  const wikiDisc = await wikiCtx.call('capture.discover', {
    intent: '只屏蔽主标题旁的编辑首段链接',
  })
  const editLead = wikiDisc.elements.find((e) => e.role === 'link' && e.name === '编辑首段')
  assert.ok(editLead)
  const wikiRes = await wikiCtx.call('capture.resolve', {
    intent: '只屏蔽主标题旁的编辑首段链接，保留导航编辑',
    groups: [{ name: '编辑首段', ids: [editLead.id] }],
  })
  assert.equal(wikiRes.picks.length, 1)
  assert.equal((await wikiCtx.call('matcher.preview', wikiRes.picks[0])).count, 1)

  // 2) 平铺 h3 重复标题链接支持前两项且不拼出 h3.title h3 a
  const flatCtx = await board(
    t,
    '<main><div id="results">' +
      Array.from(
        { length: 4 },
        (_, i) =>
          '<h3 class="title"><a data-testid="result-title" href="/p/' +
          (i + 1) +
          '">文章 ' +
          (i + 1) +
          '</a></h3>',
      ).join('') +
      '</div></main>',
  )
  const flatDisc = await flatCtx.call('capture.discover')
  const flatIds = ['文章 1', '文章 2'].map(
    (name) => flatDisc.elements.find((e) => e.role === 'link' && e.name === name).id,
  )
  const flatRes = await flatCtx.call('capture.resolve', {
    intent: '只屏蔽前两条文章标题链接',
    groups: [{ name: '前两条文章', ids: flatIds }],
  })
  assert.equal(flatRes.picks.length, 1)
  assert.deepEqual((await flatCtx.call('matcher.preview', flatRes.picks[0])).items, [
    '文章 1',
    '文章 2',
  ])

  // 3) 嵌套在 li 内部的唯一包装层与两个独立列表复用逐项 data-testid 均支持前三条
  const nestedCtx = await board(
    t,
    '<main><ul aria-label="Issues">' +
      Array.from(
        { length: 5 },
        (_, i) =>
          '<li><div data-testid="title-wrap-' +
          (i + 1) +
          '"><h3><a data-testid="issue-title" class="issue-title" href="/issues/' +
          (i + 1) +
          '">Issue ' +
          (i + 1) +
          '</a></h3></div></li>',
      ).join('') +
      '</ul></main>',
  )
  const nestedDisc = await nestedCtx.call('capture.discover')
  const nestedIds = ['Issue 1', 'Issue 2', 'Issue 3'].map(
    (name) => nestedDisc.elements.find((e) => e.role === 'link' && e.name === name).id,
  )
  const nestedRes = await nestedCtx.call('capture.resolve', {
    intent: '只屏蔽列表前三条 Issue 标题链接',
    groups: [{ name: '前三条', ids: nestedIds }],
  })
  assert.equal(nestedRes.picks.length, 1)
  assert.deepEqual((await nestedCtx.call('matcher.preview', nestedRes.picks[0])).items, [
    'Issue 1',
    'Issue 2',
    'Issue 3',
  ])

  const dupPanel = (name) =>
    '<section aria-label="' +
    name +
    '"><h2>' +
    name +
    '</h2><ul>' +
    Array.from(
      { length: 4 },
      (_, i) =>
        '<li><h3><a data-testid="issue-title-' +
        (i + 1) +
        '" class="issue-title" href="/' +
        name +
        '/' +
        (i + 1) +
        '">' +
        name +
        ' Issue ' +
        (i + 1) +
        '</a></h3></li>',
    ).join('') +
    '</ul></section>'
  const dupCtx = await board(t, '<main>' + dupPanel('甲') + dupPanel('乙') + '</main>')
  const dupDisc = await dupCtx.call('capture.discover')
  const dupIds = ['甲 Issue 1', '甲 Issue 2', '甲 Issue 3'].map(
    (name) => dupDisc.elements.find((e) => e.role === 'link' && e.name === name).id,
  )
  const dupRes = await dupCtx.call('capture.resolve', {
    intent: '只屏蔽甲列表最前面的三条 Issue 标题链接',
    groups: [{ name: '甲列表前三条', ids: dupIds }],
  })
  assert.equal(dupRes.picks.length, 1)
  assert.deepEqual((await dupCtx.call('matcher.preview', dupRes.picks[0])).items, [
    '甲 Issue 1',
    '甲 Issue 2',
    '甲 Issue 3',
  ])

  // 4) 同标签兄弟面板带唯一 ID 时仍能精确定位左侧面板同名同址链接
  const panelCtx = await board(
    t,
    '<main><div style="display:flex;gap:36px"><div id="left-panel"><h2>左侧</h2><a class="details" href="/details">详情</a></div><div id="right-panel"><h2>右侧</h2><a class="details" href="/details">详情</a></div></div></main>',
  )
  const leftPick = await panelCtx.pick('#left-panel a')
  assert.equal((await panelCtx.call('matcher.preview', leftPick)).count, 1)

  // 5) 反例：点击 aria-hidden 外观节点绝不可向上扩大成包含相邻按钮或敏感密码输入的父容器
  const sortSiblingCtx = await board(
    t,
    '<main><div id="toolbar" style="display:flex;align-items:center;gap:12px;width:320px;height:42px">' +
      '<span id="sort-visual" aria-hidden="true">Sort by</span><button id="buy">Buy</button><button id="del">Delete</button></div></main>',
  )
  await sortSiblingCtx.call('capture.pick')
  const sortStart = await sortSiblingCtx.relay.evaluate(() => messages.length)
  await sortSiblingCtx.page.locator('#sort-visual').click()
  const sortEvent = await (
    await sortSiblingCtx.relay.waitForFunction(
      (start) =>
        messages
          .slice(start)
          .find((m) => m.type === 'capture.picked' || m.type === 'capture.error'),
      sortStart,
    )
  ).jsonValue()
  assert.equal(sortEvent.type, 'capture.error')

  const pwSiblingCtx = await board(
    t,
    '<main><span id="toolbar" style="display:inline-flex;align-items:center;gap:8px;width:300px;height:40px">' +
      '<i id="icon" aria-hidden="true">Sort icon</i><input id="pw" type="password" placeholder="Secret"></span></main>',
  )
  await pwSiblingCtx.call('capture.pick')
  const pwIconStart = await pwSiblingCtx.relay.evaluate(() => messages.length)
  await pwSiblingCtx.page.locator('#icon').click()
  const pwIconEvent = await (
    await pwSiblingCtx.relay.waitForFunction(
      (start) =>
        messages
          .slice(start)
          .find((m) => m.type === 'capture.picked' || m.type === 'capture.error'),
      pwIconStart,
    )
  ).jsonValue()
  assert.equal(pwIconEvent.type, 'capture.error')
})

test('重复瀑布流卡片点选进入 L2 产出完整已核验候选，并支持 AI 结构化策略（位置/前N/条件/整卡扩展）', async (t) => {
  const html = `
    <main id="bili-feed">
      <div class="bili-video-card" style="display:none"><a href="/video/BV000">隐藏占位</a></div>
      <div class="bili-video-card" style="padding:12px"><a href="/video/BV101">普通视频一</a><span>UP甲</span></div>
      <div class="bili-video-card" style="padding:12px"><a href="/video/BV102">推广视频二</a><span>广告</span></div>
      <div class="bili-video-card" style="padding:12px"><a href="/video/BV103">小伙子懂不懂实力</a><span>友浪 | Simon</span></div>
      <div class="bili-video-card" style="padding:12px"><a href="/video/BV104">普通视频四</a><span>UP丁</span></div>
      <div class="bili-video-card" style="padding:12px"><a href="/video/BV105">推广视频五</a><span>广告</span></div>
    </main>`
  const { page, call, pick } = await board(t, html)

  // 1. 点击第 3 张可见卡片的容器留白 -> L2 重复卡片结构消歧，给出 4 个已核验候选（仍保持 ambiguous Fail-Closed 等待确认）
  const card3 = await pick('#bili-feed .bili-video-card >> nth=3', { position: { x: 4, y: 4 } })
  assert.equal(card3.clarification?.kind, 'ambiguous')
  assert.equal(card3.clarification?.siblingIndex, 3)
  assert.equal(card3.clarification?.siblingCount, 5)
  assert.equal(card3.candidates.length, 4)
  assert.match(card3.candidates[0].name, /第 3 个位置/)
  assert.match(card3.candidates[1].name, /整张卡片/)
  assert.match(card3.candidates[2].name, /所有同类卡片（共 5 张）/)
  // 每一个 L2 候选都必须真实命中且精准匹配期望数量
  assert.equal((await call('matcher.preview', card3.candidates[0])).count, 1)
  assert.equal((await call('matcher.preview', card3.candidates[1])).count, 1)
  assert.equal((await call('matcher.preview', card3.candidates[2])).count, 5)
  assert.equal((await call('matcher.preview', card3.candidates[3])).count, 1)

  // 2. capture.discover 携带已点选卡片的 layerId 时，必须把该卡片作为 selection.id 注入 elements 并带位置上下文
  const discovered = await call('capture.discover', {
    id: card3.layerId,
    intent: '只屏蔽带广告的卡片',
  })
  assert.ok(discovered.selection?.id)
  const injected = discovered.elements.find((e) => e.id === discovered.selection.id)
  assert.ok(injected)
  assert.match(injected.context, /重复卡片 · 第 3 张 \/ 共 5 张/)

  // 3. 大模型返回 condition 策略（即便 groups.ids 多附带了当前样本卡，也应按实际条件命中 2 张广告卡）
  const byCondition = await call('capture.resolve', {
    groups: [{ name: '广告卡片', ids: [injected.id] }],
    intent: '把下面带推广小标签的那种卡片都藏起来',
    selectedLayerId: card3.layerId,
    strategy: { mode: 'condition', contains: '广告', expandToCard: true },
  })
  assert.deepEqual(byCondition.unresolved, [])
  assert.equal(byCondition.picks.length, 1)
  assert.equal((await call('matcher.preview', byCondition.picks[0])).count, 2)

  // 4. L1 起点打通：用户先点选卡片内部的标题链接，再通过 strategy 扩展为固定第 3 位 / 前 2 张 / 该视频整张卡片
  const titlePick = await pick('#bili-feed a[href="/video/BV103"]')
  assert.equal(titlePick.clarification, undefined)
  const titleDiscover = await call('capture.discover', {
    id: titlePick.layerId,
    intent: '固定屏蔽第 3 个位置',
  })
  assert.ok(titleDiscover.selection?.id)

  const byPos = await call('capture.resolve', {
    groups: [{ name: '第 3 张卡片', ids: [titleDiscover.selection.id] }],
    intent: '就固定屏蔽第三个位置',
    selectedLayerId: titlePick.layerId,
    strategy: { mode: 'position', position: 3, expandToCard: true },
  })
  assert.equal(byPos.picks.length, 1)
  assert.equal((await call('matcher.preview', byPos.picks[0])).count, 1)

  const byTake = await call('capture.resolve', {
    groups: [{ name: '前 2 张卡片', ids: [titleDiscover.selection.id] }],
    intent: '屏蔽前两张卡片',
    selectedLayerId: titlePick.layerId,
    strategy: { mode: 'many', take: 2, expandToCard: true },
  })
  assert.equal(byTake.picks.length, 1)
  assert.equal((await call('matcher.preview', byTake.picks[0])).count, 2)

  const byWholeCard = await call('capture.resolve', {
    groups: [{ name: '该视频整张卡片', ids: [titleDiscover.selection.id] }],
    intent: '扩大到整张卡片',
    selectedLayerId: titlePick.layerId,
    strategy: { mode: 'specific', expandToCard: true },
  })
  assert.equal(byWholeCard.picks.length, 1)
  assert.equal((await call('matcher.preview', byWholeCard.picks[0])).count, 1)
  // 即使在前面动态插入一张新卡片，按内容反锚的整张卡片依然跟着原视频走，而按位置的仍锁死第 3 位
  await page.locator('#bili-feed').evaluate((feed) => {
    feed.insertAdjacentHTML(
      'afterbegin',
      '<div class="bili-video-card" style="padding:12px"><a href="/video/BV999">新插视频</a><span>新UP</span></div>',
    )
  })
  assert.equal((await call('matcher.preview', byWholeCard.picks[0])).count, 1)
  assert.equal((await call('matcher.preview', byPos.picks[0])).count, 1)
})
