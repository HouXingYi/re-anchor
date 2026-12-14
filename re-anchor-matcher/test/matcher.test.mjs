import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { matcher, sdkVersion } from '../dist/index.js'

const origin = 'http://127.0.0.1:48120'
const rows = ['01', '02', '03']
const edit = '<button class="edit" data-op="edit"><span>编辑</span></button>'
const row = (id) => '<article class="row" data-key="' + id + '">' + edit + '</article>'
const section = '<section>' + rows.map(row).join('') + '</section>'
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
let browser, script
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
after(async () => browser?.close())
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

test('相同证据不得重复计分，前置步骤阈值更严格，第一名与次名并列拒绝', async (t) => {
  const page = await fixture(t)
  const [same, verify, step] = await page.evaluate(async () => {
    const config = structuredClone(plan.bundle)
    config.target.signals = [
      { kind: 'name', equals: '编辑', weight: 1 },
      { kind: 'text', equals: '编辑', weight: 1 },
    ]
    const same = await read('verify', sdk.compile(config))
    config.target.signals = [...plan.bundle.target.signals, { kind: 'tag', equals: 'a', weight: 1 }]
    const tighter = sdk.compile(config)
    return [same, await read('verify', tighter), await read('step', tighter)]
  })
  assert.equal(same.reasonCode, 'INSUFFICIENT_EVIDENCE')
  assert.equal(verify.decision, 'matched')
  assert.equal(step.decision, 'mismatch')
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
