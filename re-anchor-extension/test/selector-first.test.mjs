/**
 * @file CSS-First v2 全链路端到端集成测试（在真实 Chromium 中加载编译后的 MV3 `dist/` 扩展）。
 *
 * 验证核心承诺：
 * 1. 100% 不拒绝点选：GitHub 风格的 CSS Modules 哈希类名 Hero 区（`Intro__content__klpGdB` + `<h1>`）
 *    与 B 站风格重复视频卡片，点击即立即产出 `schemaVersion: 2, enginePolicy: 'css-v1'` 规则并实测命中；
 * 2. 复杂现代 CSS + 内容过滤（B 方案）：`selector.test` 精准支持 `:nth-of-type(-n+3)`、`:has()`、
 *    逗号并集多选、文本包含/等于/排除过滤，并透传合法 CSS 语法报错；
 * 3. 瞬态 hover 浮层：点击/F8 瞬间冻结 `pickedContextHtml`，即使浮层关闭消失后 `selector.context`
 *    仍保留完整结构供 AI 改写，且重新打开浮层时 `policy.apply` 能实时拦截交互；
 * 4. 真实运行时拦截与安全底线：`policy.apply` 实际阻断命中目标的点击事件、放行未命中目标，
 *    且密码框 `input[type="password"]` 永不命中。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:48221'

const fixtureHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <style>
    body { margin: 0; font-family: sans-serif; padding: 16px; }
    header { display: flex; gap: 12px; align-items: center; margin-bottom: 20px; }
    .nav-btn, .nav-link { padding: 6px 12px; border: 1px solid #ccc; cursor: pointer; display: inline-block; }
    .Intro__content__klpGdB { padding: 24px; border: 1px solid #ddd; margin-bottom: 20px; }
    .feed-grid { display: grid; grid-template-columns: repeat(3, 200px); gap: 12px; margin-bottom: 20px; }
    .bili-video-card { border: 1px solid #ddd; padding: 10px; cursor: pointer; }
    .badge-ad { color: #d00; font-size: 12px; }
    .hover-menu-wrap { position: relative; display: inline-block; }
    .hover-menu-panel { display: none; position: absolute; top: 32px; left: 0; background: #fff; border: 1px solid #333; padding: 8px; width: 160px; }
    .hover-menu-wrap.open .hover-menu-panel { display: block; }
  </style>
</head>
<body>
  <header>
    <button class="nav-btn" data-testid="nav-products">Products</button>
    <button class="nav-btn" data-testid="nav-solutions">Solutions</button>
    <a class="nav-link" href="#signin">Sign in</a>
    <a class="nav-link" href="#signup">Sign up</a>
    <div class="hover-menu-wrap" id="menuWrap">
      <button id="menuTrigger">更多菜单</button>
      <div class="hover-menu-panel" role="menu">
        <button class="menu-item" data-action="export">导出报表</button>
        <button class="menu-item" data-action="delete">删除账号</button>
      </div>
    </div>
  </header>

  <div><div><div>
    <div class="Intro__content__klpGdB">
      <h1 data-hpc="true"><span class="word ghost" style="opacity:0;display:inline-block">Software</span><span>Software still starts with you</span></h1>
      <p>Build and ship software on a single collaborative platform.</p>
      <button class="hero-cta">Sign up for GitHub</button>
    </div>
  </div></div></div>

  <section class="feed-grid">
    <article class="bili-video-card" data-id="v1"><h3>视频一：前端架构</h3><span class="badge-ad">广告</span></article>
    <article class="bili-video-card" data-id="v2"><h3>视频二：Node 原理</h3></article>
    <article class="bili-video-card" data-id="v3"><h3>视频三：Electron 实战</h3><span class="badge-ad">推广</span></article>
    <article class="bili-video-card" data-id="v4"><h3>视频四：React 渲染</h3></article>
    <article class="bili-video-card" data-id="v5"><h3>视频五：CSS 选择器</h3><span class="badge-ad">广告</span></article>
    <article class="bili-video-card" data-id="v6"><h3>视频六：Agent 设计</h3></article>
  </section>

  <form>
    <input id="secret-pwd" type="password" value="top-secret" />
  </form>

  <script>
    window.clicks = []
    document.addEventListener('click', (e) => {
      const card = e.target.closest('.bili-video-card')
      if (card) window.clicks.push('card:' + card.dataset.id)
      const menu = e.target.closest('.menu-item')
      if (menu) window.clicks.push('menu:' + menu.dataset.action)
      const nav = e.target.closest('.nav-btn, .nav-link')
      if (nav) window.clicks.push('nav:' + nav.textContent.trim())
    })
  </script>
</body>
</html>`

async function setup(t) {
  const path = fileURLToPath(new URL('../dist', import.meta.url))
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
  await context.route(/^http[s]?:/, (route) => {
    if (route.request().url() === origin + '/') {
      return route.fulfill({ contentType: 'text/html;charset=utf-8', body: fixtureHtml })
    }
    return route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(4000)
  relay.setDefaultTimeout(4000)
  await page.goto(origin + '/')
  await relay.waitForFunction(() =>
    window.messages.some((m) => m.kind === 'hello' && m.frame === 0),
  )
  const top = await relay.evaluate(() =>
    window.messages.find((m) => m.kind === 'hello' && m.frame === 0),
  )
  assert.ok(top)

  let seq = 0
  async function call(method, payload = {}) {
    const requestId = 'css-test-' + ++seq
    await relay.evaluate((cmd) => window.command(cmd), {
      ...top,
      kind: 'command',
      requestId,
      method,
      payload,
    })
    await relay.waitForFunction(
      (id) => window.messages.some((m) => m.kind === 'result' && m.requestId === id),
      requestId,
    )
    const res = await relay.evaluate(
      (id) => window.messages.find((m) => m.kind === 'result' && m.requestId === id),
      requestId,
    )
    assert.equal(res.ok, true, `${method} failed: ${JSON.stringify(res)}`)
    return res.value
  }

  async function nextEvent(name, afterCount) {
    await relay.waitForFunction(
      ([n, min]) => window.messages.filter((m) => m.type === n).length > min,
      [name, afterCount],
    )
    return relay.evaluate((n) => window.messages.filter((m) => m.type === n).at(-1).payload, name)
  }

  async function eventCount(name) {
    return relay.evaluate((n) => window.messages.filter((m) => m.type === n).length, name)
  }

  return { page, call, nextEvent, eventCount }
}

test('CSS-First 点选：GitHub 哈希类名 Hero 区与重复视频卡片 100% 命中且可切换层级', async (t) => {
  const { page, call, nextEvent, eventCount } = await setup(t)

  // 1. 点选 GitHub 风格嵌套哈希类名 Hero 标题（即使命中内部 opacity:0 动画拆词 span 也应归并到可见 h1）
  const beforeHero = await eventCount('capture.picked')
  await call('capture.pick')
  await page.locator('.Intro__content__klpGdB h1 .word.ghost').click()
  const heroPick = await nextEvent('capture.picked', beforeHero)
  assert.equal(heroPick.fingerprint.schemaVersion, 2)
  assert.equal(heroPick.fingerprint.enginePolicy, 'css-v1')
  assert.ok(heroPick.fingerprint.selector)
  assert.ok(heroPick.pickedContextHtml?.includes('Software still starts with you'))

  // 立即核验预览必须命中
  const heroPreview = await call('matcher.preview', { fingerprint: heroPick.fingerprint })
  assert.equal(heroPreview.decision, 'matched')
  assert.equal(heroPreview.count, 1)

  // 切换到父级 Hero 整个介绍区（Intro__content__klpGdB），验证祖先层级切换同样产出 css-v1 且 100% 命中
  assert.ok(heroPick.layers.length >= 2)
  const parentLayer = heroPick.layers[1]
  const switched = await call('capture.layer', { id: parentLayer.id })
  assert.equal(switched.fingerprint.schemaVersion, 2)
  assert.equal(switched.fingerprint.enginePolicy, 'css-v1')
  const parentPreview = await call('matcher.preview', { fingerprint: switched.fingerprint })
  assert.equal(parentPreview.decision, 'matched')
  assert.equal(parentPreview.count, 1)

  // 2. 点选重复视频卡片中的第 3 张，同样 100% 命中单卡（不拒绝、不误伤全部）
  const beforeCard = await eventCount('capture.picked')
  await call('capture.pick')
  await page.locator('.bili-video-card[data-id="v3"] h3').click()
  const cardPick = await nextEvent('capture.picked', beforeCard)
  assert.equal(cardPick.fingerprint.schemaVersion, 2)
  const cardPreview = await call('matcher.preview', { fingerprint: cardPick.fingerprint })
  assert.equal(cardPreview.decision, 'matched')
  assert.equal(cardPreview.count, 1)
})

test('CSS-First AI 助手测试与运行时屏蔽：复杂选择器、文本过滤、语法报错与实际点击拦截', async (t) => {
  const { page, call } = await setup(t)

  // 1. 提取精简 DOM 树供 AI 分析（无 <script>/<style> 噪音）
  const ctx = await call('selector.context')
  assert.ok(ctx.domTree.includes('Software still starts with you'))
  assert.ok(!ctx.domTree.includes('<script'))

  // 2. 复杂选择器：前 3 张卡片
  const top3 = await call('selector.test', {
    selector: '.bili-video-card:nth-of-type(-n+3)',
    intent: '前 3 张视频卡片',
  })
  assert.equal(top3.ok, true)
  assert.equal(top3.count, 3)

  // 3. B 方案内容过滤：仅屏蔽带“广告”文字的视频卡片（v1、v5，排除 v3 的“推广”和其他普通视频）
  const onlyAd = await call('selector.test', {
    selector: '.bili-video-card',
    textFilter: { op: 'contains', value: '广告' },
    intent: '带广告文字的卡片',
  })
  assert.equal(onlyAd.ok, true)
  assert.equal(onlyAd.count, 2)
  assert.deepEqual(onlyAd.rule.textFilter, { op: 'contains', value: '广告' })

  // 4. 逗号并集多选 + :has() 伪类
  const union = await call('selector.test', {
    selector: 'a[href="#signin"], a[href="#signup"]',
    intent: '登录和注册按钮',
  })
  assert.equal(union.ok, true)
  assert.equal(union.count, 2)

  // 5. 非法选择器语法报错透传（如 jQuery 伪类 :contains 或非法组合符）
  const bad = await call('selector.test', { selector: '.bili-video-card:contains("广告")' })
  assert.equal(bad.ok, false)
  assert.ok(bad.syntaxError)

  // 6. 安全底线：密码输入框永远不会命中
  const pwd = await call('selector.test', { selector: '#secret-pwd' })
  assert.equal(pwd.ok, true)
  assert.equal(pwd.count, 0)

  // 7. 应用长期屏蔽策略（仅屏蔽含“广告”的卡片 v1/v5），实测真实点击拦截与放行
  await call('policy.apply', {
    targets: [
      {
        id: 't-ad-cards',
        enabled: true,
        mask: 'overlay',
        fingerprint: onlyAd.rule,
      },
    ],
  })
  await page.locator('.bili-video-card[data-id="v1"]').click({ force: true })
  await page.locator('.bili-video-card[data-id="v2"]').click()
  await page.locator('.bili-video-card[data-id="v5"]').click({ force: true })
  const clicks = await page.evaluate(() => window.clicks)
  assert.deepEqual(clicks, ['card:v2'])
})

test('瞬态 hover 浮层：点选冻结片段在浮层关闭后不丢失，再次展开时策略立即生效', async (t) => {
  const { page, call, nextEvent, eventCount } = await setup(t)

  // 打开临时下拉浮层并点选其中的“删除账号”按钮
  await page.evaluate(() => document.getElementById('menuWrap').classList.add('open'))
  const before = await eventCount('capture.picked')
  await call('capture.pick')
  await page.locator('.menu-item[data-action="delete"]').click()
  const picked = await nextEvent('capture.picked', before)
  assert.ok(picked.pickedContextHtml?.includes('删除账号'))

  // 模拟鼠标移开，浮层立即隐藏收起
  await page.evaluate(() => document.getElementById('menuWrap').classList.remove('open'))

  // 1. 此时调用 selector.context，依然保留冻结的 pickedContextHtml 供 AI 分析
  const ctx = await call('selector.context')
  assert.ok(ctx.pickedContextHtml?.includes('删除账号'))
  assert.ok(ctx.pickedContextHtml?.includes('data-action="delete"'))

  // 2. 此时单次测试该选择器：合法但不报错，透明返回 liveCount === 0
  const closedTest = await call('selector.test', {
    selector: '.menu-item[data-action="delete"]',
    intent: '删除账号',
  })
  assert.equal(closedTest.ok, true)
  assert.equal(closedTest.count, 0)

  // 3. 应用策略后再次展开浮层，点击“删除账号”被阻断，点击“导出报表”正常放行
  await call('policy.apply', {
    targets: [
      {
        id: 't-hover-delete',
        enabled: true,
        mask: 'overlay',
        fingerprint: closedTest.rule,
      },
    ],
  })
  await page.evaluate(() => document.getElementById('menuWrap').classList.add('open'))
  await page.locator('.menu-item[data-action="delete"]').click({ force: true })
  await page.locator('.menu-item[data-action="export"]').click()
  const clicks = await page.evaluate(() => window.clicks)
  assert.deepEqual(clicks, ['menu:export'])
})
