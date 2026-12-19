/**
 * @fileoverview `@re-anchor/matcher` 端到端与契约测试套件。
 *
 * 本文件职责：
 * - 基于 Node 内置 `node:test` 与 Playwright Chromium，将编译后的公开产物 `dist/index.js`
 *   通过 esbuild 打包注入本地拦截的合成页面，端到端覆盖匹配引擎的全部公开行为与边界不变量：
 *   - 编译器白名单、不可变性、模式切换规整与 CSS 属性词法依赖提取；
 *   - 四种匹配模式（`specific`/`position`/`many`/`condition`）、多条件同行交集与 `take` 全量守卫；
 *   - 相邻矩形网格布局组（`layoutGroup`）与悬浮面板（`popup`：容器/idref/popover/裁剪边界/安全面）；
 *   - 同构区域标题消歧（`region.heading`）、行缓存失效与事件捕获同步复核（`checkTarget`）；
 *   - L0 直接命中、L1 局部恢复与剪枝预算、证据分组防重复计分、并列歧义、跨 Open/Closed Shadow DOM
 *     以及原生 `<label>` / ARIA 无障碍名称与多值角色解析。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `pnpm --filter @re-anchor/matcher run test` 驱动（先 `tsc` 构建，再运行本测试集）。
 * - 下游：仅通过 `../dist/index.js` 验证公开 API 与打包产物，确保目录重构后对外契约完全一致。
 */

import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { matcher, sdkVersion } from '../dist/index.js'

/** 测试页面统一的模拟源站，所有用例通过 `page.route` 离线拦截响应 */
const origin = 'http://127.0.0.1:48120'
/** 默认合成列表的三条业务行键 */
const rows = ['01', '02', '03']
/** 标准编辑按钮片段（同时具备 role=button、name=编辑、data-op=edit 三类证据） */
const edit = '<button class="edit" data-op="edit"><span>编辑</span></button>'
/** 生成带业务键的单行 HTML 片段 */
const row = (id) => '<article class="row" data-key="' + id + '">' + edit + '</article>'
/** 默认三行商品/订单列表区域 HTML */
const section = '<section>' + rows.map(row).join('') + '</section>'
/** 多数测试用例复用的标准 `onePerUnit` 基准指纹配置 */
const fp = {
  schemaVersion: 1,
  enginePolicy: 'dom-v1',
  intent: '每行逐一定位，不含其他卡片中的编辑',
  scope: { origin, pathPrefix: '/orders', roots: [] },
  region: { css: 'section', cardinality: 'one' },
  units: { css: 'article', unitKey: 'data-key' },
  target: {
    cardinality: 'onePerUnit',
    css: ['.edit'],
    must: [{ kind: 'role', equals: 'button' }],
    exclude: [{ kind: 'ancestor', css: '.unrelated' }],
    signals: [
      { kind: 'name', equals: '编辑', weight: 4 },
      { kind: 'attribute', name: 'data-op', equals: 'edit', weight: 3 },
      { kind: 'ancestor', css: '.row', weight: 3 },
    ],
  },
  verify: {
    ready: 'regionVisible',
    empty: 'requireEvidence',
    emptyCss: '.empty',
    coverage: 'eachUnit',
  },
}
/** 全局共享的 Playwright 浏览器实例与 esbuild 打包后的浏览器端 SDK 脚本 */
let browser, script

/** 验证 `layoutDescendant` 仅排除无布局框的后代（hidden/display:none），透明或 aria-hidden 控件仍会触发排除 */
test('布局后代检查排除无布局框的控件，透明控件仍参与判断，编译器收集相关属性', async (t) => {
  const rule = { kind: 'layoutDescendant', css: 'input[type=file][data-upload]' }
  const config = { ...fp, target: { ...fp.target, exclude: [rule] } }
  assert.ok(matcher.compile(config).attributes.includes('data-upload'))
  assert.throws(() =>
    matcher.compile({ ...fp, target: { ...fp.target, exclude: [{ ...rule, css: '' }] } }),
  )
  const page = await fixture(t, '<div hidden><input type="file" data-upload></div>', config)
  const results = await page.evaluate((feature) => {
    const box = document.querySelector('div')
    const input = box.firstElementChild
    const check = () => sdk.matchesFeature(document.body, feature, document)
    const hidden = check()
    box.hidden = false
    input.style.display = 'none'
    const removed = check()
    input.style.display = ''
    input.setAttribute('aria-hidden', 'true')
    input.style.opacity = '0'
    const transparent = check()
    input.removeAttribute('data-upload')
    return [hidden, removed, transparent, check()]
  }, rule)
  assert.deepEqual(results, [false, false, true, false])
})

/** 验证 `specific`/`position`/`many`/`condition` 在同一行集合上的行为差异、换序联动及歧义/非法条件拒绝 */
test('四种匹配模式共用行边界，位置随换序移动，条件排除缺失与歧义值', async (t) => {
  const page = await fixture(t)
  const results = await page.evaluate(async () => {
    for (const [i, row] of [...document.querySelectorAll('article')].entries()) {
      row.insertAdjacentHTML(
        'beforeend',
        '<span class="stock">' + ['库存 9 件', '库存 12 件', ''][i] + '</span>',
      )
    }
    const single = {
      ...plan.bundle,
      target: { ...plan.bundle.target, cardinality: 'one', css: ['section [data-key="01"] .edit'] },
      identity: { kind: 'unitKeyEquals', key: 'data-key', expected: '01' },
      verify: { ...plan.bundle.verify, coverage: 'specifiedUnit' },
    }
    const keys = async (inPlan) =>
      (await read('verify', sdk.compile({ ...single, ...inPlan }))).keys
    const which = () => keys({ mode: 'position', position: 1 })
    const less = () =>
      keys({ mode: 'condition', condition: { css: '.stock', op: 'lt', value: '10' } })
    const first = await which()
    const all = await keys({ mode: 'many' })
    document.querySelector('section').append(document.querySelector('article'))
    const moved = await which()
    const one = await keys({ mode: 'specific' })
    const filtered = await less()
    const attr = await keys({
      mode: 'condition',
      condition: { css: ':scope', attribute: 'data-key', op: 'equals', value: '03' },
    })
    document
      .querySelector('[data-key="01"]')
      .insertAdjacentHTML('beforeend', '<span class="stock">2</span>')
    return { first, all, moved, one, filtered, attr, ambiguous: await less() }
  })
  assert.deepEqual(results, {
    first: ['01'],
    all: ['01', '02', '03'],
    moved: ['02'],
    one: ['01'],
    filtered: ['01'],
    attr: ['03'],
    ambiguous: [],
  })
  assert.throws(() => matcher.compile({ ...fp, mode: 'position', position: 0 }))
  assert.throws(() =>
    matcher.compile({
      ...fp,
      mode: 'condition',
      condition: { css: '.stock', op: 'lt', value: 'undefined' },
    }),
  )
})

/** 验证复合条件 `and` 的同行交集求值、额外属性观察依赖采集，以及编译器对嵌套/超量/非法运算符的拦截 */
test('多条件仅在同一行求交集，额外属性纳入观察，拒绝嵌套和超量条件', async (t) => {
  const extra = { css: ':scope', attribute: 'data-department', op: 'equals', value: '运营' }
  const condition = { css: '.status', op: 'equals', value: '已启用', and: [extra] }
  const filter = { ...fp, mode: 'condition', condition }
  assert.ok(matcher.compile(filter).attributes.includes('data-department'))
  for (const and of [[condition], Array(4).fill(extra), [{ ...extra, op: 'gt' }], {}]) {
    assert.throws(() => matcher.compile({ ...filter, condition: { ...condition, and } }))
  }
  const page = await fixture(t, section, filter)
  const keys = await page.evaluate(async () => {
    const rows = document.querySelectorAll('article')
    for (const [i, row] of rows.entries()) {
      row.dataset.department = i ? '运营' : '设计'
      row.insertAdjacentHTML(
        'beforeend',
        '<span class="status">' + (i === 1 ? '已停用' : '已启用') + '</span>',
      )
    }
    const before = (await read('verify')).keys
    rows[1].querySelector('.status').textContent = '已启用'
    return [before, (await read('live')).keys]
  })
  assert.deepEqual(keys, [['03'], ['02', '03']])
})

/** 验证 `target.take` 绑定当前文档顺序、与事件复核 `checkTarget` 一致性，以及缺项时整体清空停止 */
test('前两行绑定当前列表顺序，缺少应命中操作时整体停止', async (t) => {
  const config = { ...fp, mode: 'many', target: { ...fp.target, take: 2 } }
  assert.throws(() => matcher.compile({ ...config, region: undefined }), /INVALID_FINGERPRINT/)
  assert.throws(
    () => matcher.compile({ ...config, mode: 'position', position: 1 }),
    /INVALID_FINGERPRINT/,
  )
  const page = await fixture(t, section + '<aside>' + row('04') + '</aside>', config)
  const checked = await page.evaluate(async () => {
    const move = document.querySelector('[data-key="01"]')
    const thirdButton = document.querySelector('[data-key="03"] .edit')
    const eventBefore = a.checkTarget(plan, [thirdButton])
    const first = (await read()).keys
    move.parentElement.append(move)
    const moved = (await read('live')).keys
    const eventAfter = a.checkTarget(plan, [thirdButton])
    document.querySelector('[data-key="02"] .edit').remove()
    const missing = (await read('live')).keys
    return { first, moved, eventBefore, eventAfter, missing }
  })
  assert.deepEqual(checked, {
    first: ['01', '02'],
    moved: ['02', '03'],
    eventBefore: 'exclude',
    eventAfter: 'match',
    missing: [],
  })
})

/** 验证 `layoutGroup.cells` 精确卡位定位、跳过中间卡位时 `layoutBounds` 拒绝合并以及事件复核一致性 */
test('组合区域精确匹配指定卡位，保留所选位置之间的独立项', async (t) => {
  const { units, ...base } = fp
  const group = {
    anchorCss: '.hero',
    side: 'right',
    rows: 2,
    columns: 3,
    cells: [
      { row: 1, column: 3 },
      { row: 1, column: 1 },
    ],
  }
  const config = {
    ...base,
    mode: 'many',
    target: {
      cardinality: 'many',
      css: ['.tile'],
      must: [],
      exclude: [],
      signals: [],
      layoutGroup: group,
    },
    verify: { ready: 'regionVisible', empty: 'reject', coverage: 'target' },
  }
  for (const layoutGroup of [
    { ...group, row: 1 },
    { ...group, cells: [] },
    {
      ...group,
      cells: [
        { row: 1, column: 1 },
        { row: 1, column: 1 },
      ],
    },
    { ...group, cells: [{ row: 3, column: 1 }] },
  ])
    assert.throws(() => matcher.compile({ ...config, target: { ...config.target, layoutGroup } }))
  const tiles = ['01', '02', '03', '04', '05', '06']
    .map((key) => '<article class="tile" data-key="' + key + '"><button>打开</button></article>')
    .join('')
  const page = await fixture(
    t,
    '<style>section{display:grid;grid-template-columns:repeat(5,120px);grid-auto-rows:90px;gap:8px}.hero{grid-area:1/1/3/3}</style>' +
      '<section><div class="hero">轮播</div>' +
      tiles +
      '</section>',
    config,
  )
  const checked = await page.evaluate(async () => {
    const result = a.query(plan, 'verify')
    const selected = result.targets.map((ref) => a.resolve(ref))
    const middle = document.querySelector('[data-key="02"] button')
    const right = document.querySelector('[data-key="03"] button')
    const centerOutside = a.checkTarget(plan, [middle, middle.parentElement])
    const rightInside = a.checkTarget(plan, [right, right.parentElement])
    return {
      keys: selected.map((node) => node.getAttribute('data-key')),
      bounds: sdk.layoutBounds(selected) ?? null,
      centerOutside,
      rightInside,
    }
  })
  assert.deepEqual(checked, {
    keys: ['01', '03'],
    bounds: null,
    centerOutside: 'exclude',
    rightInside: 'match',
  })
})

/** 验证条件模式依赖的自定义属性变动能及时驱动观察器在 `empty` 与 `matched` 之间切换 */
test('条件字段属性变化触发观察器，无适用行时返回明确空集', async (t) => {
  const page = await fixture(t, section, {
    ...fp,
    mode: 'condition',
    condition: { css: ':scope', attribute: 'data-stock', op: 'lte', value: '10' },
  })
  const rows = await page.evaluate(async () => {
    const counts = []
    const stop = a.observe(plan, ({ current }) =>
      counts.push([current.decision, current.targets.length]),
    )
    const first = document.querySelector('article')
    first.dataset.stock = '9'
    await new Promise((r) => setTimeout(r))
    first.dataset.stock = '12'
    await new Promise((r) => setTimeout(r))
    stop()
    return counts
  })
  assert.deepEqual(rows, [
    ['empty', 0],
    ['matched', 1],
    ['empty', 0],
  ])
})
/** 测试套件启动钩子：用 esbuild 打包 `dist/index.js` 为浏览器 IIFE 并启动无头 Chromium */
before(async () => {
  const built = await build({
    entryPoints: ['dist/index.js'],
    bundle: true,
    write: false,
    globalName: 'sdk',
    format: 'iife',
    platform: 'browser',
  })
  script = built.outputFiles[0].text
  browser = await chromium.launch()
})

/** 测试套件收尾钩子：关闭共享浏览器实例 */
after(async () => browser?.close())

/**
 * 为单个测试用例创建隔离页面，拦截 `/orders` 返回指定 HTML，注入打包后的 `sdk`，
 * 并在页面全局挂载适配器 `window.a`、编译计划 `window.plan` 与便捷查询函数 `window.read`。
 *
 * @param t 当前 `node:test` 上下文（用于注册页面自动关闭）
 * @param html 注入到 `<body>` 内的合成 DOM 片段
 * @param config 默认编译并挂载到 `window.plan` 的指纹配置
 */
async function fixture(t, html = section, config = fp) {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.route(origin + '/**', (route) =>
    route.fulfill({ contentType: 'text/html;charset=utf-8', body: '<!doctype html><body>' + html }),
  )
  await page.goto(origin + '/orders')
  await page.addScriptTag({ content: script })
  await page.evaluate((config) => {
    window.a = sdk.createDOMAdapter(document)
    window.plan = sdk.matcher.compile(config)
    window.read = async (mode = 'verify', rule = plan) => {
      const result = await sdk.matcher.query(rule, a, mode)
      const keys = result.targets.map((ref) => a.resolve(ref)?.closest('article')?.dataset.key)
      return { ...result, keys }
    }
  }, config)
  return page
}

/** 悬浮面板系列用例复用的基准指纹（采用 `container` 公共容器锚点关系） */
const popupFingerprint = {
  schemaVersion: 1,
  enginePolicy: 'dom-v1',
  intent: '投稿面板',
  scope: fp.scope,
  region: { css: '#upload-menu', cardinality: 'one' },
  target: {
    cardinality: 'one',
    css: ['#upload-menu'],
    must: [{ kind: 'visible', equals: true }],
    exclude: [],
    signals: [],
    popup: { triggerCss: '#upload', relation: 'container', containerCss: '#upload-block' },
  },
  verify: { ready: 'regionVisible', empty: 'reject', coverage: 'target' },
}

/** 验证悬浮规则通过边界指针/焦点监听捕获纯 CSS `:hover`/`:focus-within` 显隐，且不污染普通规则的观察行为 */
test('悬浮规则在 CSS 悬停、焦点进入、关闭后重开时及时更新，普通规则仍沿用原有观察', async (t) => {
  const page = await fixture(
    t,
    `<style>
      #upload-block { width: 120px }
      #upload-menu { display: none; width: 100px }
      #upload-block:is(:hover, :focus-within) #upload-menu { display: block }
    </style>
    <button id="outside">其他按钮</button>
    <div id="upload-block">
      <button id="upload">投稿</button>
      <div id="upload-menu"><a href="/post">视频投稿</a></div>
    </div>`,
    popupFingerprint,
  )
  await page.evaluate(() => {
    window.opened = []
    window.ordinary = []
    const { popup, ...staticTarget } = plan.bundle.target
    const record =
      (list) =>
      ({ current }) =>
        list.push({
          reason: current.reasonCode ?? null,
          ids: current.targets.map((ref) => a.resolve(ref)?.id),
        })
    a.observe(plan, record(opened))
    a.observe(sdk.compile({ ...plan.bundle, target: staticTarget }), record(ordinary))
  })

  const query = () => page.evaluate(() => opened)
  assert.deepEqual(await query(), [{ reason: 'POPUP_CLOSED', ids: [] }])
  await page.hover('#upload')
  await page.waitForFunction(() => opened.length === 2)
  await page.hover('#outside')
  await page.waitForFunction(() => opened.length === 3)
  await page.focus('#upload')
  await page.waitForFunction(() => opened.length === 4)
  await page.focus('#outside')
  await page.waitForFunction(() => opened.length === 5)
  assert.deepEqual(await query(), [
    { reason: 'POPUP_CLOSED', ids: [] },
    { reason: null, ids: ['upload-menu'] },
    { reason: 'POPUP_CLOSED', ids: [] },
    { reason: null, ids: ['upload-menu'] },
    { reason: 'POPUP_CLOSED', ids: [] },
  ])
  assert.deepEqual(await page.evaluate(() => ordinary), [{ reason: 'REGION_HIDDEN', ids: [] }])
})

/** 验证 `popupBounds` 按外层滚动裁剪视口计算真实可见高度（长内容合法，过大的可见视口仍判 `POPUP_UNSAFE`） */
test('长悬浮内容按实际滚动视口验证，过大的可见浮层仍拒绝', async (t) => {
  const page = await fixture(
    t,
    `<div id="upload-block">
      <button id="upload">投稿</button>
      <div id="clip" style="width:360px;height:62vh;overflow:auto">
        <div id="upload-menu" style="height:2487px"><a href="/post">视频投稿</a></div>
      </div>
    </div>`,
    popupFingerprint,
  )
  const result = await page.evaluate(() => {
    const surface = document.querySelector('#upload-menu')
    const clip = document.querySelector('#clip')
    return {
      decision: a.query(plan, 'verify').decision,
      height: sdk.popupBounds(surface).height,
      clipHeight: clip.clientHeight,
      scrollHeight: surface.offsetHeight,
    }
  })
  assert.equal(result.decision, 'matched')
  assert.equal(Math.round(result.height), result.clipHeight)
  assert.equal(result.scrollHeight, 2487)
  await page.$eval('#clip', (el) => {
    el.style.height = '94vh'
  })
  assert.equal(await page.evaluate(() => a.query(plan, 'verify').reasonCode), 'POPUP_UNSAFE')
})

/** 验证 `idref` 关系定位面板内单个控件，及锚点失配、重复面板、超大尺寸、敏感类名与密码框触发暂停 */
test('浮层允许精确定位面板内单个控件，失去唯一锚点或变成敏感面板时暂停', async (t) => {
  const rule = {
    ...popupFingerprint,
    target: {
      ...popupFingerprint.target,
      css: ['.item'],
      signals: [
        { kind: 'name', equals: '视频投稿', weight: 5 },
        { kind: 'tag', equals: 'a', weight: 2 },
      ],
      popup: { triggerCss: '#upload', relation: 'idref' },
    },
  }
  for (const popup of [
    { relation: 'container', triggerCss: '#upload' },
    { relation: 'idref', triggerCss: '#upload', containerCss: '#upload-block' },
    { relation: 'idref', triggerCss: '' },
  ])
    assert.throws(() => matcher.compile({ ...rule, target: { ...rule.target, popup } }))
  assert.throws(() => matcher.compile({ ...rule, region: undefined }), /popup.scope/)
  assert.throws(() => matcher.compile({ ...rule, mode: 'many' }), /popup.scope/)

  const page = await fixture(
    t,
    `<button id="upload" aria-controls="upload-menu">投稿</button>
    <div id="upload-menu" style="width:160px"><a class="item" id="post" href="/post">视频投稿</a></div>
    <div id="other"><a class="item" href="/other">别处的投稿</a></div>`,
    rule,
  )
  assert.ok(matcher.compile(rule).attributes.includes('aria-controls'))
  const checked = await page.evaluate(() => {
    const trigger = document.querySelector('#upload')
    const menu = document.querySelector('#upload-menu')
    const read = (mode = 'verify') => {
      const result = a.query(plan, mode)
      return [result.reasonCode ?? null, result.targets.map((ref) => a.resolve(ref)?.id)]
    }
    const single = read()
    const css = read('css')
    const inside = a.checkTarget(plan, [menu.querySelector('#post')])
    const outside = a.checkTarget(plan, [document.querySelector('#other .item')])
    trigger.setAttribute('aria-controls', 'other')
    const moved = read()
    trigger.setAttribute('aria-controls', 'upload-menu')
    menu.after(menu.cloneNode(true))
    const duplicate = read()
    menu.nextElementSibling.remove()
    menu.style.width = '100vw'
    const wide = read()
    menu.style.width = '160px'
    menu.style.height = '100vh'
    const tall = read()
    menu.style.height = ''
    menu.className = 'login-popover'
    const login = read()
    menu.className = ''
    menu.insertAdjacentHTML('beforeend', '<input type="password">')
    return { single, css, inside, outside, moved, duplicate, wide, tall, login, protected: read() }
  })
  assert.deepEqual(checked, {
    single: [null, ['post']],
    css: [null, ['post']],
    inside: 'match',
    outside: 'exclude',
    moved: ['POPUP_ANCHOR_CHANGED', []],
    duplicate: ['POPUP_AMBIGUOUS', []],
    wide: ['POPUP_UNSAFE', []],
    tall: ['POPUP_UNSAFE', []],
    login: ['POPUP_UNSAFE', []],
    protected: ['POPUP_UNSAFE', []],
  })
})

/** 验证原生 HTML `popover` 通过 `toggle` 事件在无 DOM 变更时实时更新，且退订后不再接收回调 */
test('原生 popover 在无 DOM 变更时跟踪 toggle，退订后停止跟踪', async (t) => {
  const page = await fixture(
    t,
    `<button id="upload" popovertarget="upload-menu">投稿</button>
    <div id="upload-menu" popover><a href="/post">视频投稿</a></div>`,
    {
      ...popupFingerprint,
      target: { ...popupFingerprint.target, popup: { triggerCss: '#upload', relation: 'idref' } },
    },
  )
  await page.evaluate(() => {
    window.opened = []
    window.stopWatching = a.observe(plan, ({ current }) => opened.push(current.targets.length))
    document.querySelector('#upload-menu').showPopover()
  })
  await page.waitForFunction(() => opened.length === 2)
  await page.evaluate(() => document.querySelector('#upload-menu').hidePopover())
  await page.waitForFunction(() => opened.length === 3)
  const observed = await page.evaluate(async () => {
    const menu = document.querySelector('#upload-menu')
    stopWatching()
    const toggled = new Promise((resolve) =>
      menu.addEventListener('toggle', resolve, { once: true }),
    )
    menu.showPopover()
    await toggled
    return opened
  })
  assert.deepEqual(observed, [0, 1, 0])
})

/** 验证 `region.heading` 全半角空白归一化、局部路径与可见性消歧，以及模块自身作为目标时的事件复核 */
test('同构区域标题按可见性和局部路径精确核验，观察、预览及首击处理都检查区域自身', async (t) => {
  const config = {
    ...fp,
    region: {
      css: '.panel',
      cardinality: 'one',
      heading: { css: ':scope > h2', equals: '热榜 A' },
    },
    target: {
      cardinality: 'one',
      css: ['.panel'],
      must: [{ kind: 'self', css: '.panel' }],
      signals: [],
      exclude: [],
    },
    verify: { ready: 'regionVisible', empty: 'reject', coverage: 'target' },
  }
  delete config.units
  for (const heading of [
    null,
    {},
    { css: 'h2', equals: '  ' },
    { css: 'h2', equals: '字'.repeat(81) },
    { css: 'h2', equals: '标题', index: 1 },
  ]) {
    assert.throws(
      () => matcher.compile({ ...config, region: { ...config.region, heading } }),
      /INVALID_FINGERPRINT/,
    )
  }
  const buildPanel = (label, key) =>
    '<section class="panel" data-key="' +
    key +
    '"><h2>' +
    label +
    '</h2><article><h2>热榜 A</h2><button>编辑</button></article></section>'
  const page = await fixture(
    t,
    buildPanel('热榜   Ａ', 'alpha') + buildPanel('热榜 AB', 'beta'),
    config,
  )
  const inspect = () =>
    page.evaluate(() => {
      const [first, second] = document.querySelectorAll('.panel')
      const check = (panel) =>
        a.checkTarget(plan, [panel.querySelector('button'), panel.querySelector('article'), panel])
      const result = a.query(plan, 'verify')
      return {
        decision: result.decision,
        keys: result.targets.map((ref) => a.resolve(ref).dataset.key),
        hits: [check(first), check(second)],
      }
    })
  assert.deepEqual(await inspect(), {
    decision: 'matched',
    keys: ['alpha'],
    hits: ['match', 'exclude'],
  })
  assert.equal((await page.evaluate(() => read('css'))).targets.length, 2)
  await page.evaluate(() => {
    window.changes = []
    window.stopWatching = a.observe(plan, (d) => changes.push(d.current.decision))
    document.querySelector('[data-key=beta] > h2').textContent = '热榜 A'
  })
  await page.waitForFunction(() => changes.includes('uncertain'))
  assert.deepEqual(await inspect(), {
    decision: 'uncertain',
    keys: [],
    hits: ['uncertain', 'uncertain'],
  })
  await page.evaluate(() => {
    document.querySelector('[data-key=beta] > h2').hidden = true
    document.body.append(document.querySelector('[data-key=alpha]'))
  })
  await page.waitForFunction(() => changes.at(-1) === 'matched')
  assert.deepEqual(await inspect(), {
    decision: 'matched',
    keys: ['alpha'],
    hits: ['exclude', 'match'],
  })
  await page.evaluate(() => {
    const panel = document.querySelector('[data-key=alpha]')
    panel.prepend(panel.querySelector('h2').cloneNode(true))
  })
  assert.equal((await inspect()).decision, 'uncertain')
  await page.evaluate(() => stopWatching())
})

/** 验证启用 `RowCache` 时，同构区域标题互换导致 `area` 易主后能正确重置缓存并切换命中集合 */
test('带有行缓存的同构区域标题变化后重建命中集合', async (t) => {
  const config = { ...fp, region: { ...fp.region, heading: { css: 'h2', equals: '待处理' } } }
  const panel = (name, id) => '<section><h2>' + name + '</h2>' + row(id) + '</section>'
  const page = await fixture(t, panel('待处理', 'A') + panel('已完成', 'B'), config)
  await page.evaluate(() => {
    window.changes = []
    window.stopWatching = a.observe(plan, (d) =>
      changes.push(d.current.targets.map((r) => a.resolve(r).closest('article').dataset.key)),
    )
    const titles = document.querySelectorAll('h2')
    titles[0].textContent = '已完成'
    titles[1].textContent = '待处理'
  })
  await page.waitForFunction(() => changes.length > 1)
  assert.deepEqual(await page.evaluate(() => changes), [['A'], ['B']])
  await page.evaluate(() => stopWatching())
})

/** 验证 `visible` 特征同时排除 `hidden`、透明祖先（`opacity: 0`）与零尺寸元素，且与 `checkTarget` 一致 */
test('可见入口组排除透明祖先、隐藏与零尺寸入口，实际事件检查与复核一致', async (t) => {
  const config = {
    ...fp,
    target: {
      cardinality: 'many',
      css: ['section a'],
      must: [{ kind: 'visible', equals: true }],
      signals: [],
      exclude: [],
    },
    verify: { ready: 'regionVisible', empty: 'reject', coverage: 'target' },
  }
  delete config.units
  const page = await fixture(
    t,
    '<section><a href="/one">入口</a><a hidden href="/hidden">隐藏</a><div style="opacity:0"><a href="/fade">渐隐</a></div><a style="display:inline-block;width:0;height:0" href="/empty"></a></section>',
    config,
  )
  assert.equal((await page.evaluate(() => read())).targets.length, 1)
  const check = () => page.evaluate(() => a.checkTarget(plan, [document.querySelector('div a')]))
  assert.notEqual(await check(), 'match')
  await page.locator('div').evaluate((el) => (el.style.opacity = 1))
  assert.equal(await check(), 'match')
  assert.equal((await page.evaluate(() => read())).targets.length, 2)
})

/** 验证 L1 扫描利用硬性 `self` 约束收窄 500+ 链接页面的搜索预算，且在同一范围内出现新重复项时仍拒绝 */
test('大型链接页的硬性 self 约束可收窄搜索预算，仍拒绝同一范围内的新歧义', async (t) => {
  const self = { kind: 'self', css: 'a[href="/selected"]' }
  const config = {
    ...fp,
    target: {
      cardinality: 'one',
      css: ['.obsolete'],
      must: [{ kind: 'role', equals: 'link' }, self],
      exclude: [],
      signals: [
        { ...self, weight: 3 },
        { kind: 'tag', equals: 'a', weight: 2 },
      ],
    },
    verify: { ready: 'regionVisible', empty: 'reject', coverage: 'target' },
  }
  delete config.units
  const other = '<a href="/other">条目</a>'
  const selected = '<a href="/selected">条目</a>'
  const page = await fixture(t, '<section>' + other.repeat(500) + selected + '</section>', config)
  assert.equal((await page.evaluate(() => read())).decision, 'matched')
  await page
    .locator('section')
    .evaluate((node, html) => node.insertAdjacentHTML('beforeend', html), selected)
  assert.notEqual((await page.evaluate(() => read())).decision, 'matched')
})

/** 验证 `compile` 深拷贝隔离、深度冻结不可变性，以及拒绝未知字段、非法版本/策略/权重/互斥覆盖配置 */
test('编译产物不可变，禁止未知策略、可执行字段、非法规则与互斥身份', () => {
  const clone = structuredClone(fp)
  const plan = matcher.compile(clone)
  assert.equal(plan.sdkVersion, sdkVersion)
  assert.ok(Object.isFrozen(plan.bundle.target.signals[0]))
  clone.target.css[0] = 'body'
  assert.equal(plan.bundle.target.css[0], '.edit')
  assert.ok(plan.attributes.includes('data-op'))
  for (const change of [
    { js: 'doSomething()' },
    { enginePolicy: 'unknown' },
    { schemaVersion: 2 },
    { identity: { kind: 'unitKeyEquals', key: 'data-key', expected: '01' } },
    { target: { ...fp.target, signals: [{ kind: 'text', equals: '编辑', weight: Infinity }] } },
    { target: { ...fp.target, must: [{ kind: 'arbitraryFunction' }] } },
    { verify: { ...fp.verify, coverage: 'specifiedUnit' } },
  ])
    assert.throws(
      () => matcher.compile({ ...fp, ...change }),
      /INVALID_FINGERPRINT|UNSUPPORTED_VERSION/,
    )
})

/** 验证逐行覆盖、原始 CSS 证据计数、区域外/祖先硬排除、样式漂移触发 L1 局部恢复以及证据不足诊断 */
test('逐行覆盖、CSS 原始证据、硬排除、样式漂移与同数误选', async (t) => {
  const page = await fixture(t, '<aside>' + edit + '</aside>' + section)
  const initial = await page.evaluate(() => read())
  assert.deepEqual(initial.keys, rows)
  assert.equal(initial.verification.rawCount, 4)
  assert.equal(initial.source, 'direct')
  await page.evaluate((button) => {
    document
      .querySelector('article')
      .insertAdjacentHTML('beforeend', '<div class="unrelated">' + button + '</div>')
    document
      .querySelectorAll('article:nth-child(n+2) button')
      .forEach((el) => (el.className = 'drift'))
  }, edit)
  const raw = await page.evaluate(() => read('css'))
  const verified = await page.evaluate(() => read())
  assert.equal(raw.targets.length, 3)
  assert.deepEqual(verified.keys, rows)
  assert.deepEqual(verified.verification.excluded, [
    { reason: 'outsideRegion', count: 1 },
    { reason: 'excluded', count: 1 },
  ])
  assert.equal(verified.source, 'local')
  assert.equal(verified.decision, 'matched')
  await page.evaluate(() =>
    document.querySelector('article:last-child button').removeAttribute('data-op'),
  )
  const insufficient = await page.evaluate(() => read())
  assert.deepEqual(insufficient.keys, ['01', '02'])
  assert.deepEqual(insufficient.missingUnits, ['03'])
  assert.equal(insufficient.conflicts[0].score, 0.7)
  assert.equal(insufficient.decision, 'mismatch')
})

/** 验证 `identity`（`unitKeyEquals`）在列表换序后保持 L1 跟踪，以及删除、虚拟列表缺行、重复键/缺失键判定 */
test('指定对象换序、删除、重复键和缺失键均按原值判断', async (t) => {
  const config = structuredClone(fp)
  config.identity = { kind: 'unitKeyEquals', key: 'data-key', expected: '01' }
  config.target.cardinality = 'one'
  config.target.css = ['article:first-child > button']
  config.verify = { ...config.verify, coverage: 'specifiedUnit', empty: 'reject' }
  const page = await fixture(t, section, config)
  await page.evaluate(() =>
    document.querySelector('section').append(document.querySelector('article')),
  )
  const reordered = await page.evaluate(() => read())
  assert.deepEqual(reordered.keys, ['01'])
  assert.equal(reordered.source, 'local')
  await page.evaluate(() => document.querySelector('article:last-child').remove())
  assert.equal((await page.evaluate(() => read())).reasonCode, 'OBJECT_MISSING')
  await page.evaluate(() => document.querySelector('section').setAttribute('aria-rowcount', '20'))
  assert.equal((await page.evaluate(() => read())).reasonCode, 'COVERAGE_UNPROVEN')
  await page.evaluate(() => (document.querySelector('article').dataset.key = '03'))
  assert.equal((await page.evaluate(() => read())).reasonCode, 'IDENTITY_UNPROVEN')
  await page.evaluate(() => document.querySelector('article').removeAttribute('data-key'))
  assert.equal((await page.evaluate(() => read())).reasonCode, 'IDENTITY_UNPROVEN')
})

/** 验证同源 `name`/`text` 仅计一组独立证据、`verify` 返回候选得分明细，以及领先差不足时拒绝并列歧义 */
test('相同证据不得重复计分，验证返回候选得分，第一名与次名并列拒绝', async (t) => {
  const page = await fixture(t)
  const [same, verify] = await page.evaluate(async () => {
    const config = structuredClone(plan.bundle)
    config.target.signals = [
      { kind: 'name', equals: '编辑', weight: 1 },
      { kind: 'text', equals: '编辑', weight: 1 },
    ]
    const same = await read('verify', sdk.compile(config))
    config.target.signals = [...plan.bundle.target.signals, { kind: 'tag', equals: 'a', weight: 1 }]
    const tighter = sdk.compile(config)
    return [same, await read('verify', tighter)]
  })
  assert.equal(same.reasonCode, 'INSUFFICIENT_EVIDENCE')
  assert.equal(verify.decision, 'matched')
  assert.equal(verify.verification.candidates.filter((c) => c.winner).length, 3)
  await page.evaluate(
    (button) => document.querySelector('article').insertAdjacentHTML('afterbegin', button),
    edit,
  )
  const result = await page.evaluate(() => read())
  assert.equal(result.decision, 'uncertain')
  assert.equal(result.conflicts[0].runnerUpGap, 0)
  assert.deepEqual(result.keys, ['02', '03'])
  assert.deepEqual(result.missingUnits, ['01'])
})

/** 验证区域未挂载（waiting）、`aria-busy`（NOT_READY）、无空态证据（uncertain）、可见空态（empty）、重名区域与非法 CSS 抛错 */
test('区分未加载、无证据、明确空集、非法 CSS 和区域冲突', async (t) => {
  const page = await fixture(t, '')
  assert.equal((await page.evaluate(() => read())).decision, 'waiting')
  await page.evaluate(() => (document.body.innerHTML = '<section aria-busy="true"></section>'))
  assert.equal((await page.evaluate(() => read())).reasonCode, 'NOT_READY')
  await page.evaluate(() => document.querySelector('section').removeAttribute('aria-busy'))
  assert.equal((await page.evaluate(() => read())).decision, 'uncertain')
  await page.evaluate(
    () => (document.querySelector('section').innerHTML = '<div class="empty">暂无项目</div>'),
  )
  assert.equal((await page.evaluate(() => read())).decision, 'empty')
  await page.evaluate(() => document.body.append(document.createElement('section')))
  assert.equal((await page.evaluate(() => read())).reasonCode, 'AMBIGUOUS_REGION')
  await assert.rejects(
    page.evaluate(() => {
      const invalid = structuredClone(plan.bundle)
      invalid.target.css = ['.edit:(']
      return read('verify', sdk.compile(invalid))
    }),
    /INVALID_SELECTOR/,
  )
})

/** 验证观察器增量 `Delta` 序列与退订释放、DOM 变更后首击 `checkTarget` 同步拦截，以及脱离节点引用解析为 `null` */
test('增量订阅变更与退订，先于观察器投递同步拦截新行，失效引用不再解析', async (t) => {
  const page = await fixture(t, '<aside>' + edit + '</aside>' + section)
  const checks = await page.evaluate((html) => {
    window.changes = []
    window.stopWatching = sdk.matcher.observe(plan, a, (delta) => changes.push(delta))
    document.querySelector('section').insertAdjacentHTML('beforeend', html)
    const newNode = document.querySelector('article:last-child button')
    const check = a.checkTarget(plan, [newNode.firstChild, newNode])
    const other = a.checkTarget(plan, [document.querySelector('aside button')])
    return [check, other]
  }, row('04'))
  assert.deepEqual(checks, ['match', 'exclude'])
  await page.evaluate(() =>
    document
      .querySelector('article button')
      .replaceWith(document.querySelector('article button').cloneNode(true)),
  )
  await page.evaluate(() =>
    document.querySelector('article button').setAttribute('data-op', 'delete'),
  )
  const result = await page.evaluate(() => {
    stopWatching()
    document.querySelector('section').remove()
    return {
      stale: a.resolve(changes[0].added[0]),
      steps: changes.map((d) => [d.sequence, d.added.length, d.removed.length]),
    }
  })
  assert.deepEqual(result.steps, [
    [1, 3, 0],
    [2, 1, 0],
    [3, 1, 1],
    [4, 0, 1],
  ])
  assert.equal(result.stale, null)
  assert.equal(await page.evaluate(() => changes.length), 4)
})

/** 验证多层嵌套 Open ShadowRoot 动态挂载与根重建的自动感知，以及遇到 Closed ShadowRoot 时报告 `unavailable` */
test('双层 Open Shadow 动态挂载、根重建和 Closed Shadow 不可用', async (t) => {
  const config = structuredClone(fp)
  config.scope.roots = ['#outer', '#inner'].map((css) => ({ kind: 'openShadow', host: { css } }))
  const page = await fixture(t, '<div id="outer"></div>', config)
  await page.evaluate(() => {
    window.changes = []
    window.stopWatching = sdk.observe(plan, a, (d) => changes.push(d.current.decision))
    outer.attachShadow({ mode: 'open' }).innerHTML = '<div id="inner"></div>'
  })
  await page.evaluate(
    (html) =>
      (document
        .querySelector('#outer')
        .shadowRoot.querySelector('#inner')
        .attachShadow({ mode: 'open' }).innerHTML = html),
    section,
  )
  await page.waitForFunction(() => changes.at(-1) === 'matched', null, { timeout: 2500 })
  await page.evaluate(() => {
    outer.shadowRoot.innerHTML = '<div id="inner"></div>'
    outer.shadowRoot.querySelector('#inner').attachShadow({ mode: 'closed' })
  })
  assert.deepEqual(
    await page.evaluate(() => {
      stopWatching()
      return changes
    }),
    ['unavailable', 'matched', 'unavailable'],
  )
})

/** 验证无 `units` 约束的纯 `many` 模式仅核验 L0 直接命中且保持 `verification.unitCount === null` */
test('无行约束的多项查询只核验直接候选，保留未证明覆盖的状态', async (t) => {
  const multiple = structuredClone(fp)
  delete multiple.units
  multiple.target.cardinality = 'many'
  multiple.verify.coverage = 'target'
  const page = await fixture(t, section, multiple)
  await page.evaluate(() => (document.querySelector('button').className = 'renamed'))
  const result = await page.evaluate(() => read())
  assert.deepEqual(result.keys, ['02', '03'])
  assert.equal(result.verification.unitCount, null)
  assert.equal(result.decision, 'matched')
  assert.equal(result.source, 'direct')
})

/** 验证区域祖先属性触发排除条件时 `RowCache` 整区失效，以及事件扫描超过 300 预算时保守返回 `uncertain` */
test('观察缓存遇到上层排除条件变化时整区失效，事件预算耗尽时拒绝猜测', async (t) => {
  const page = await fixture(t)
  await page.evaluate(() => {
    window.counts = []
    window.stopWatching = sdk.observe(plan, a, (delta) => counts.push(delta.current.targets.length))
    document.querySelector('section').className = 'unrelated'
  })
  await page.evaluate(() => document.querySelector('section').removeAttribute('class'))
  assert.deepEqual(
    await page.evaluate(() => {
      stopWatching()
      return counts
    }),
    [3, 0, 3],
  )
  const check = await page.evaluate(() => {
    const row = document.querySelector('article')
    row.insertAdjacentHTML('beforeend', '<button>查看</button>'.repeat(300))
    return a.checkTarget(plan, [row.querySelector('.edit'), row])
  })
  assert.equal(check, 'uncertain')
  assert.equal((await page.evaluate(() => read())).decision, 'matched')
})

/** 验证 CSS 词法分析提取转义、注释、Unicode、命名空间与大小写属性名，并忽略属性值内部方括号 */
test('属性依赖采用 CSS 解码后的名称，增量观察和实时复核与浏览器原生选择一致', async (t) => {
  const attributes = [
    ['data-\\73 tate', 'data-state'],
    ['/* note */data-confirm', 'data-confirm'],
    ['data-状态', 'data-状态'],
    ['data-x\\:y', 'data-x:y'],
    ['*|data-z', 'data-z'],
    ['|data-empty', 'data-empty'],
    ['data-ÉTAT', 'data-État'],
  ]
  const selectors = attributes.map(([css]) => '[' + css + ']').join(',')
  const css = 'button:is(' + selectors + ',[title="[ignored]"])'
  const rule = {
    ...fp,
    target: { cardinality: 'one', css: [css], must: [], exclude: [], signals: [] },
    verify: { ready: 'regionVisible', empty: 'reject', coverage: 'target' },
  }
  delete rule.units
  const page = await fixture(t, '<section><button>操作</button></section>', rule)
  const result = await page.evaluate(async (entries) => {
    const button = document.querySelector('button')
    const changes = []
    const stop = a.observe(plan, ({ current }) => changes.push(current.targets.length))
    const comparisons = []
    for (const [, name] of entries) {
      for (const enabled of [true, false]) {
        button.toggleAttribute(name, enabled)
        // 推进两轮微任务以等待共享 MutationObserver 回调与合并后的扫描完成，无需依赖定时器
        await new Promise((resolve) => queueMicrotask(() => queueMicrotask(resolve)))
        comparisons.push({
          name,
          enabled,
          native: button.matches(plan.bundle.target.css[0]),
          observed: changes.at(-1) === 1,
          live: a.checkTarget(plan, [button]) === 'match',
        })
      }
    }
    stop()
    return { comparisons, changes, attributes: plan.attributes }
  }, attributes)
  for (const check of result.comparisons) {
    assert.equal(check.native, check.enabled, check.name)
    assert.equal(check.live, check.native, check.name)
    assert.equal(check.observed, check.native, check.name)
  }
  assert.equal(result.changes.length, 1 + 2 * attributes.length)
  assert.ok(!result.attributes.includes('ignored'), '属性值中的方括号不是依赖')
})

/** 验证 `label[for]`、包裹 `<label>`、`aria-owns`、`aria-labelledby` 均优先于字面文本，重绑 `for` 后实时刷新 */
test('原生标签与 ARIA 引用优先于字面文本，重绑标签后实时更新同名按钮', async (t) => {
  const page = await fixture(
    t,
    '<label for="save">确认下单</label><section><button id="save">提交</button>' +
      '<button id="draft">提交</button><label>批量提交<button>提交</button></label>' +
      '<button aria-owns="suffix">提交</button><span id="suffix">订单</span>' +
      '<button aria-labelledby="label" aria-label="备用">提交</button><span hidden id="label">发送订单</span></section>',
  )
  const result = await page.evaluate(async () => {
    const fp = structuredClone(plan.bundle)
    delete fp.units
    fp.verify.coverage = 'target'
    fp.target = {
      cardinality: 'one',
      css: ['button'],
      must: [
        { kind: 'role', equals: 'button' },
        { kind: 'name', equals: '确认下单' },
      ],
      exclude: [],
      signals: [],
    }
    const buttons = [...document.querySelectorAll('button')]
    const names = buttons.map(sdk.accessibleName)
    const rule = sdk.compile(fp)
    const hits = []
    const stop = a.observe(rule, ({ current }) =>
      hits.push(current.targets.map((ref) => a.resolve(ref).id)),
    )
    document.querySelector('label').htmlFor = 'draft'
    const firstClick = buttons.slice(0, 2).map((button) => a.checkTarget(rule, [button]))
    await new Promise((resolve) => queueMicrotask(() => queueMicrotask(resolve)))
    stop()
    return { names, hits, firstClick }
  })
  assert.deepEqual(result.names, ['确认下单', '提交', '批量提交', '提交订单', '发送订单'])
  assert.deepEqual(result.hits, [['save'], ['draft']])
  assert.deepEqual(result.firstClick, ['exclude', 'match'])
})

/** 验证 L1 角色预筛选覆盖原生 `<summary>` 及多值 `role="button checkbox"`，准确检出同名操作并列歧义 */
test('局部候选复用原生和显式角色，不能把两个同名操作误报为唯一', async (t) => {
  const pair = (key, control) =>
    '<article class="row" data-key="' + key + '">' + edit + control + '</article>'
  const html =
    '<section>' +
    pair('native', '<details><summary data-op="edit">编辑</summary></details>') +
    pair('explicit', '<div data-op="edit" role="button checkbox">编辑</div>') +
    pair('other', '<div data-op="edit" role="checkbox button">编辑</div>') +
    '</section>'
  const page = await fixture(t, html)
  const result = await page.evaluate(() => read('verify'))
  assert.equal(result.decision, 'uncertain')
  assert.deepEqual(result.missingUnits, ['native', 'explicit'])
  assert.deepEqual(result.keys, ['other'])
  assert.equal(
    await page.evaluate(() => a.checkTarget(plan, [document.querySelector('button')])),
    'uncertain',
  )
})

/** 验证 Portal 下拉弹层外壳包含受控 listbox 且非密码 combobox 豁免 autocomplete=new-password，而真实密码框仍受阻断 */
test('Portal 下拉面板可按内部受控 listbox 唯一关联，非密码 combobox 不误判敏感而真密码框仍拒绝', async (t) => {
  const html = `
    <style>
      #box { position: relative; padding: 12px; }
      #combo { width: 140px; height: 28px; }
      #portal { position: fixed; left: 12px; top: 44px; width: 220px; height: 120px; background: #fff; }
      .opt { display: block; height: 28px; }
    </style>
    <div id="box">
      <input id="combo" role="combobox" type="text" autocomplete="new-password" aria-controls="_r_93__list" />
    </div>
    <div>
      <div id="portal">
        <div>
          <div role="listbox" id="_r_93__list" style="height:0;width:0;overflow:hidden">
            <div role="option">Alpha</div>
          </div>
          <div class="opt" title="Alpha">Alpha</div>
        </div>
      </div>
    </div>`
  const page = await fixture(t, html)
  const result = await page.evaluate(() => {
    const portal = document.querySelector('#portal')
    const combo = document.querySelector('#combo')
    const anchor = { relation: 'idref', triggerCss: '#combo' }
    const located = sdk.locatePopup(document, anchor, 'div:has(> div > #_r_93__list)')
    const allowedPanel = sdk.isPopupPanel(portal)
    const comboInPanel = document.createElement('input')
    comboInPanel.setAttribute('role', 'combobox')
    comboInPanel.setAttribute('autocomplete', 'new-password')
    portal.append(comboInPanel)
    const stillAllowedWithCombobox = sdk.isPopupPanel(portal)
    const currentPasswordCombo = document.createElement('input')
    currentPasswordCombo.setAttribute('role', 'combobox')
    currentPasswordCombo.setAttribute('autocomplete', 'current-password')
    portal.append(currentPasswordCombo)
    const blockedWithCurrentPasswordCombo = sdk.isPopupPanel(portal)
    currentPasswordCombo.remove()
    const realPassword = document.createElement('input')
    realPassword.type = 'password'
    portal.append(realPassword)
    const blockedWithPassword = sdk.isPopupPanel(portal)
    return {
      matchedTrigger: located.trigger === combo,
      matchedPanel: located.panel === portal,
      reason: located.reason ?? null,
      allowedPanel,
      stillAllowedWithCombobox,
      blockedWithCurrentPasswordCombo,
      blockedWithPassword,
    }
  })
  assert.deepEqual(result, {
    matchedTrigger: true,
    matchedPanel: true,
    reason: null,
    allowedPanel: true,
    stillAllowedWithCombobox: true,
    blockedWithCurrentPasswordCombo: false,
    blockedWithPassword: false,
  })
})

/** 验证存量或持久化使用 UUID v4 作为合法业务主键的规则在运行期仍正常匹配 */
test('持久化业务 UUID v4 行键在运行期保持兼容，不误伤存量业务规则', async (t) => {
  const html = `
    <div id="orders">
      <div class="row" data-order-id="550e8400-e29b-41d4-a716-446655440001"><a href="/o/1">订单 1</a></div>
      <div class="row" data-order-id="550e8400-e29b-41d4-a716-446655440002"><a href="/o/2">订单 2</a></div>
    </div>`
  const page = await fixture(t, html)
  const result = await page.evaluate(() => {
    const fp = {
      schemaVersion: 1,
      enginePolicy: 'dom-v1',
      intent: '指定订单',
      scope: { origin: location.origin, pathPrefix: location.pathname, roots: [] },
      region: { css: '#orders', cardinality: 'one' },
      units: { css: '[data-order-id]', unitKey: 'data-order-id' },
      identity: {
        kind: 'unitKeyEquals',
        key: 'data-order-id',
        expected: '550e8400-e29b-41d4-a716-446655440001',
      },
      target: {
        cardinality: 'one',
        css: ['#orders a'],
        must: [{ kind: 'role', equals: 'link' }],
        exclude: [],
        signals: [],
      },
      verify: { ready: 'regionVisible', coverage: 'specifiedUnit', empty: 'reject' },
    }
    const match = a.query(sdk.compile(fp), 'verify')
    return {
      decision: match.decision,
      count: match.targets.length,
      text: match.targets.map((ref) => a.resolve(ref).textContent),
    }
  })
  assert.deepEqual(result, { decision: 'matched', count: 1, text: ['订单 1'] })
})

/** 验证卡片自身既是 units 行单元又是 target 目标时，verify 查询与实时事件拦截（checkTarget）均一致命中 */
test('重复卡片自身作为 units 单元时，按位置与按条件筛选在预览和实时拦截下保持一致', async (t) => {
  const html = `
    <div id="feed">
      <div class="video-card"><a href="/video/BV1">普通视频一</a><span>UP甲</span></div>
      <div class="video-card"><a href="/video/BV2">推广内容</a><span>广告</span></div>
      <div class="video-card"><a href="/video/BV3">普通视频三</a><span>UP乙</span></div>
    </div>`
  const page = await fixture(t, html)
  const result = await page.evaluate(() => {
    const base = {
      schemaVersion: 1,
      enginePolicy: 'dom-v1',
      intent: '重复卡片测试',
      scope: { origin: location.origin, pathPrefix: location.pathname, roots: [] },
      region: { css: '#feed', cardinality: 'one' },
      units: { css: 'div.video-card' },
      target: {
        cardinality: 'onePerUnit',
        css: ['div.video-card'],
        must: [{ kind: 'visible', equals: true }],
        exclude: [],
        signals: [],
      },
      verify: { ready: 'regionVisible', coverage: 'eachUnit', empty: 'reject' },
    }
    const cards = [...document.querySelectorAll('.video-card')]
    const adPlan = sdk.compile({
      ...base,
      mode: 'condition',
      condition: { css: ':scope', op: 'contains', value: '广告' },
    })
    const posPlan = sdk.compile({ ...base, mode: 'position', position: 3 })
    const adVerify = a.query(adPlan, 'verify')
    const posVerify = a.query(posPlan, 'verify')
    return {
      adMatched: adVerify.targets.map((ref) => a.resolve(ref).querySelector('a')?.textContent),
      adLiveHit: a.checkTarget(adPlan, [cards[1].querySelector('a'), cards[1]]),
      adLiveMiss: a.checkTarget(adPlan, [cards[0].querySelector('a'), cards[0]]),
      posMatched: posVerify.targets.map((ref) => a.resolve(ref).querySelector('a')?.textContent),
      posLiveHit: a.checkTarget(posPlan, [cards[2].querySelector('a'), cards[2]]),
      posLiveMiss: a.checkTarget(posPlan, [cards[0].querySelector('a'), cards[0]]),
    }
  })
  assert.deepEqual(result, {
    adMatched: ['推广内容'],
    adLiveHit: 'match',
    adLiveMiss: 'exclude',
    posMatched: ['普通视频三'],
    posLiveHit: 'match',
    posLiveMiss: 'exclude',
  })
})

/** 验证 v2 CSS-First 规则（主选择器、多选、文本过滤 contains/equals/notContains、备用路径兜底与密码安全红线） */
test('v2 css-v1 规则支持复杂 CSS 多选、文本过滤、备用路径兜底与实时点击拦截', async (t) => {
  const html = `
    <div id="feed">
      <div class="card"><a href="/v/1">科技新闻</a><span>推荐</span></div>
      <div class="card"><a href="/v/2">限时推广</a><span>广告</span></div>
      <div class="card"><a href="/v/3">编程教程</a><span>广告</span></div>
      <div class="card"><input type="password" value="secret"><span>密码区</span></div>
    </div>`
  const page = await fixture(t, html)
  const result = await page.evaluate(() => {
    const scope = { origin: location.origin, pathPrefix: location.pathname, roots: [] }
    const adRule = sdk.compile({
      schemaVersion: 2,
      enginePolicy: 'css-v1',
      intent: '带广告的卡片',
      scope,
      selector: '#feed .card',
      textFilter: { op: 'contains', value: '广告' },
    })
    const notAdRule = sdk.compile({
      schemaVersion: 2,
      enginePolicy: 'css-v1',
      intent: '非广告卡片',
      scope,
      selector: '#feed .card',
      textFilter: { op: 'notContains', value: '广告' },
    })
    const fallbackRule = sdk.compile({
      schemaVersion: 2,
      enginePolicy: 'css-v1',
      intent: '备用路径兜底',
      scope,
      selector: '#non-existent',
      fallbackSelectors: ['#feed .card:nth-of-type(1)'],
    })
    const cards = [...document.querySelectorAll('#feed .card')]
    const adMatch = a.query(adRule, 'verify')
    const notAdMatch = a.query(notAdRule, 'verify')
    const fbMatch = a.query(fallbackRule, 'verify')
    return {
      adCount: adMatch.targets.length,
      adLiveHit: a.checkTarget(adRule, [cards[1].querySelector('a'), cards[1]]),
      adLiveMiss: a.checkTarget(adRule, [cards[0].querySelector('a'), cards[0]]),
      // 包含 input[type=password] 的第 4 张卡片自动被安全红线排除，仅剩第 1 张非广告卡
      notAdCount: notAdMatch.targets.length,
      fbCount: fbMatch.targets.length,
    }
  })
  assert.deepEqual(result, {
    adCount: 2,
    adLiveHit: 'match',
    adLiveMiss: 'exclude',
    notAdCount: 1,
    fbCount: 1,
  })
})
