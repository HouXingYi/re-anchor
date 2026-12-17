/**
 * @file 大图相邻视觉卡片组（`layoutGroup`）端到端行为测试。
 *
 * 上下游位置：
 * - 上游：由 `pnpm --filter @re-anchor/extension run test` 经 `node --test` 执行。
 * - 下游：使用 esbuild 将 `src/picker/picker.ts` 与 `src/content/*` 打包注入真实 Chromium（Playwright）合成页，
 *   验证单卡点选、镜像布局、已屏蔽卡位排除、单块合并高亮/遮罩、卡片间隙点击、多格组合并及静态快照离线复验。
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'

let browser, bundle
/** 打包点选器、覆盖层、屏蔽守卫、快照取证与预览会话为浏览器注入脚本，并启动无头 Chromium。 */
before(async () => {
  const result = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
      contents: `
        import {compile,createDOMAdapter} from '@re-anchor/matcher'
        import {picker} from './picker/picker'
        import {overlay} from './content/overlay'
        import {policyGuards} from './content/guards'
        import {snapshot} from './content/evidence'
        import {previewSession} from './content/preview'
        // 仅在测试夹具中临时截获 overlay 内部的闭合 ShadowRoot 引用，用于断言实际绘制的覆盖框几何属性
        const attach = Element.prototype.attachShadow
        let shadow
        Element.prototype.attachShadow=function(init){return shadow=attach.call(this,init)}
        const display=overlay()
        Element.prototype.attachShadow=attach
        const adapter=createDOMAdapter(document)
        const guards=policyGuards(adapter,display,()=>{},()=>{})
        const session=previewSession(adapter,display,()=>{})
        const events=[]
        const selection=picker('9-12-13',(type,payload)=>events.push({type,payload}),()=>({origin:location.origin,pathPrefix:'/',roots:[]}),display.hover,adapter,guards.blocked)
        addEventListener('click', event => selection.handle(event, event.composedPath()[0]), true)
        const discover=()=>selection.discover('大图旁的卡片').elements.filter(e=>e.context.startsWith('组合区域') || e.context.startsWith('按位置'))
        const resolve=item=>selection.resolve([{name:item.name,ids:[item.id]}],item.name)
        const match=fp=>{const result=adapter.query(compile(fp),'verify');return result.targets.map(ref=>adapter.resolve(ref).id)}
        const freeze=fp=>snapshot(adapter,fp)
        const boxes=()=>Array.from(shadow.children,el=>[el.style.left,el.style.top,el.style.width,el.style.height,el.textContent])
        Object.assign(window,{selection,guards,session,discover,resolve,match,freeze,boxes,compile,events})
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

/**
 * 构建包含 5 列 CSS Grid、跨两行两列大图（支持左/右镜像）及 11 张卡片（其中 6 张位于大图旁、5 张位于下方）的合成页面。
 *
 * @param t 当前测试上下文，用于注册页面自动关闭钩子
 * @param mirror 为 `true` 时大图居右、6 张相邻卡片位于大图左侧；为 `false` 时大图居左、卡片居右
 */
async function open(t, mirror = false) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 760 } })
  t.after(() => page.close())
  const markup = `<!doctype html>
  <style>
  body{margin:0} #shelf {display:grid;width:1040px;grid-template-columns:repeat(5,200px);gap:10px;grid-auto-rows:112px}
  .hero {grid-row:1/3;grid-column:${mirror ? '4/6' : '1/3'}}
  </style>
  <div id="shelf">
    <section class="hero"><img alt="图"><a href="/hero">活动详情</a></section>
    ${Array.from({ length: 11 }, (_, i) => `<div class="${i === 3 ? 'promoted' : 'article-tile'}" id="tile${i}"><a href="/item${i}">详情${i}</a></div>`).join('')}
  </div>`
  await page.route('https://catalog.test/', (r) =>
    r.fulfill({ contentType: 'text/html', body: markup }),
  )
  await page.goto('https://catalog.test/')
  await page.addScriptTag({ content: bundle })
  return page
}

/**
 * 辅助函数：启动点选态，按需验证悬停时的蓝色覆盖框边界，点击目标并断言收到 `capture.picked` 事件。
 *
 * @param page Playwright 页面实例
 * @param selector 待点击元素的 CSS 选择器
 * @param hovered 可选的预期高亮框对应元素选择器
 * @returns `capture.picked` 事件载荷
 */
async function pick(page, selector, hovered) {
  await page.evaluate(() => {
    events.length = 0
    selection.pick()
  })
  const target = page.locator(selector)
  if (hovered) {
    await target.hover()
    const { x, y, width, height } = await page.locator(hovered).boundingBox()
    const border = [[x + 'px', y + 'px', width + 'px', height + 'px', '']]
    await page.waitForFunction(
      (expected) => JSON.stringify(boxes()) === expected,
      JSON.stringify(border),
    )
  }
  await target.click()
  const event = await page.evaluate(() => events[0])
  assert.equal(event?.type, 'capture.picked', JSON.stringify(event))
  return event.payload
}

test('手动点选第二张卡的封面或标题可确认同一卡位，换内容后保留卡位', async (t) => {
  const page = await open(t)
  await page.locator('#tile1').evaluate((card) => {
    card.innerHTML = `<a id="cover" href="/item1" style="display:block"><img alt="" width="200" height="40" style="display:block"></a>
      <h3 style="margin:0"><a id="title" href="/item1">第二条推荐</a></h3>
      <button id="more-actions" type="button" aria-label="更多操作"><span aria-hidden="true">⋯</span></button>`
  })

  const cover = await pick(page, '#cover img', '#tile1')
  const slot = cover.fingerprint.target.layoutGroup
  assert.ok(slot, '默认指纹应识别为卡位')
  assert.deepEqual([slot.side, slot.row, slot.column], ['right', 1, 2])
  assert.equal(cover.candidates[0].count, 1)
  assert.deepEqual(await page.evaluate((fp) => match(fp), cover.fingerprint), ['tile1'])
  await page.evaluate((fingerprint) => session.preview({ fingerprint }), cover.fingerprint)
  await page.waitForFunction(() => boxes().length === 1)
  assert.deepEqual(await page.evaluate(() => boxes()), [['630px', '0px', '200px', '112px', '']])
  await page.evaluate(() => session.clear())

  const coverLayer = cover.layers.find(({ name }) => name.startsWith('链接'))
  assert.ok(coverLayer, '仍然可以选择封面链接所在层级')
  assert.deepEqual(
    await page.evaluate((id) => match(selection.layer(id).fingerprint), coverLayer.id),
    ['cover'],
  )

  const title = await pick(page, '#title', '#tile1')
  assert.deepEqual(title.fingerprint.target.layoutGroup, slot)
  assert.deepEqual(await page.evaluate((fp) => match(fp), title.fingerprint), ['tile1'])

  const button = await pick(page, '#more-actions span', '#more-actions')
  assert.deepEqual(await page.evaluate((fp) => match(fp), button.fingerprint), ['more-actions'])

  const replay = await page.evaluate((fp) => {
    const card = document.querySelector('#tile1')
    const replacement = card.cloneNode()
    replacement.id = 'new-tile'
    replacement.innerHTML = '<a href="/another-item">换一换后的推荐</a>'
    card.replaceWith(replacement)
    const refreshed = match(fp)
    document.querySelector('#shelf').style.gridTemplateColumns = 'repeat(4,200px)'
    return { refreshed, changedLayout: match(fp) }
  }, cover.fingerprint)
  assert.deepEqual(replay, { refreshed: ['new-tile'], changedLayout: [] })
})

test('第二卡已屏蔽时仍可点选和发现第三卡，排除涉及第二卡的范围', async (t) => {
  const page = await open(t)
  await page.evaluate(() => {
    const before = discover()
    const second = resolve(before.find((e) => e.name.includes('第1行第2列'))).picks[0]
    window.previousGrid = before[0]
    guards.apply([
      {
        id: 'second-card',
        enabled: true,
        revision: 1,
        fingerprint: second.fingerprint,
        mask: 'overlay',
      },
    ])
  })
  await page.waitForFunction(() => guards.blocked(document.querySelector('#tile1')))

  const third = await pick(page, '#tile2')
  assert.deepEqual(third.fingerprint.target.layoutGroup, {
    anchorCss: 'section.hero',
    side: 'right',
    rows: 2,
    columns: 3,
    row: 1,
    column: 3,
  })
  assert.deepEqual(await page.evaluate((fp) => match(fp), third.fingerprint), ['tile2'])

  const options = await page.evaluate(() => discover())
  assert.ok(options.some((e) => e.name.includes('第2行整行')))
  assert.ok(options.every((e) => !e.parentId || options.some((parent) => parent.id === e.parentId)))
  assert.ok(options.every((e) => !/6 张卡片|第1行整行|第1行第2列|第2列整列/.test(e.name)))
  const found = options.find((e) => e.name.includes('第1行第3列'))
  assert.ok(found)
  assert.deepEqual(
    await page.evaluate((item) => match(resolve(item).picks[0].fingerprint), found),
    ['tile2'],
  )
  assert.equal(await page.evaluate(() => resolve(previousGrid).issues[0].code), 'stale')
})

test('卡片中的非链接节点已屏蔽时不把它扩大成整卡', async (t) => {
  const page = await open(t)
  await page.evaluate(() => {
    document
      .querySelector('#tile1')
      .insertAdjacentHTML('beforeend', '<span id="caption">说明</span>')
    const second = discover().find((e) => e.name.includes('第1行第2列'))
    const { scope } = resolve(second).picks[0].fingerprint
    guards.apply([
      {
        id: 'second-card-caption',
        enabled: true,
        revision: 1,
        fingerprint: {
          schemaVersion: 1,
          enginePolicy: 'dom-v1',
          intent: '定位说明',
          mode: 'specific',
          scope,
          target: { cardinality: 'one', css: ['#caption'], must: [], signals: [], exclude: [] },
          verify: { ready: 'documentReady', coverage: 'target', empty: 'reject' },
        },
        mask: 'overlay',
      },
    ])
  })
  await page.waitForFunction(() => guards.blocked(document.querySelector('#caption')))
  assert.equal(await page.evaluate(() => guards.blocked(document.querySelector('#tile1'))), false)
  const options = await page.evaluate(() => discover().map((e) => e.name))
  assert.ok(options.some((name) => name.includes('第1行第3列')))
  assert.ok(options.every((name) => !/6 张卡片|第1行整行|第1行第2列|第2列整列/.test(name)))
  assert.equal((await pick(page, '#tile1')).fingerprint.target.layoutGroup, undefined)
})

test('一个区域高亮和遮罩，逐项拦截，保留大图和下方同类卡片，冻结后仍命中', async (t) => {
  const page = await open(t)
  const state = await page.evaluate(() => {
    const item = discover()[0]
    const { picks } = resolve(item)
    const { fingerprint: fp } = picks[0]
    window.fp = fp
    const snap = freeze(fp)
    window.snap = snap
    session.preview({ fingerprint: fp })
    return [
      picks.length,
      picks[0].ids.length,
      match(fp),
      snap.expected.length,
      snap.rect,
      item.rect,
    ]
  })
  const ids = Array.from({ length: 6 }, (_, i) => 'tile' + i)
  const rect = { x: 420, y: 0, width: 620, height: 234 }
  assert.deepEqual(state, [1, 1, ids, 6, rect, rect])
  await page.waitForFunction(() => boxes().length === 1)
  assert.deepEqual(await page.evaluate(() => boxes()), [['420px', '0px', '620px', '234px', '']])
  await page.evaluate(() => {
    session.clear()
    guards.preview(fp, 'overlay')
  })
  await page.waitForFunction(() => boxes()[0]?.[4] === '此区域已被限制')
  assert.deepEqual(await page.evaluate(() => boxes()), [
    ['420px', '0px', '620px', '234px', '此区域已被限制'],
  ])
  assert.deepEqual(
    await page.evaluate(() =>
      Array.from(document.links, (a) =>
        guards.intercept(new MouseEvent('click'), [a, a.parentElement]),
      ),
    ),
    [false, ...Array(6).fill(true), ...Array(5).fill(false)],
  )
  assert.deepEqual(
    await page.evaluate(() => {
      guards.preview()
      document.body.replaceWith(new DOMParser().parseFromString(snap.html, 'text/html').body)
      return match(fp)
    }),
    ids,
  )
})

test('镜像排列按画面定位一行、一列、单格，拒绝错误的行列编号', async (t) => {
  const page = await open(t, true)
  const result = await page.evaluate(() => {
    const items = discover()
    const get = (name) => resolve(items.find((e) => e.name.includes(name))).picks[0].fingerprint
    const fp = get('第2行第3列')
    const matches = [match(get('第2行整行')), match(get('第2列整列')), match(fp)]
    for (const row of [0, 1.5, 3]) {
      fp.target.layoutGroup.row = row
      try {
        compile(fp)
        matches.push('accepted')
      } catch {
        matches.push('rejected')
      }
    }
    return [items[0].name, ...matches]
  })
  assert.deepEqual(result, [
    '大图左侧的 6 张卡片',
    ['tile3', 'tile4', 'tile5'],
    ['tile1', 'tile4'],
    ['tile5'],
    'rejected',
    'rejected',
    'rejected',
  ])
})

test('换内容或刷新卡片后规则可复用，AI 等待期间已替换的编号不可复用，缺项、插入和改列不扩大范围', async (t) => {
  const page = await open(t)
  const results = await page.evaluate(() => {
    const item = discover()[0]
    const fp = resolve(item).picks[0].fingerprint
    const first = document.querySelector('#tile0')
    first.firstChild.textContent = '新推荐'
    const counts = [match(fp).length]
    first.replaceWith(first.cloneNode(true))
    counts.push(resolve(item).issues[0].code, match(fp).length)
    const shelf = document.querySelector('#shelf')
    const inserted = document.createElement('button')
    shelf.insertBefore(inserted, document.querySelector('#tile1'))
    counts.push(match(fp).length)
    inserted.remove()
    document.querySelector('#tile1').replaceChildren()
    counts.push(match(fp).length)
    document.querySelector('#tile1').innerHTML = '<a href="/a">恢复</a>'
    shelf.style.gridTemplateColumns = 'repeat(4,200px)'
    counts.push(match(fp).length)
    shelf.style.gridTemplateColumns = ''
    document.querySelector('#tile2').innerHTML = '<input type="password">'
    counts.push(match(fp).length)
    return { counts, remaining: discover().map((item) => item.name) }
  })
  assert.deepEqual(results.counts, [6, 'stale', 6, 0, 0, 0, 0])
  assert.ok(results.remaining.some((name) => name.includes('第1行第2列')))
  assert.ok(
    results.remaining.every((name) => !/6 张卡片|第1行整行|第1行第3列|第3列整列/.test(name)),
  )
})

test('卡位层级能在原卡、同行、同列、整块之间切换，整块不含轮播和下方卡片', async (t) => {
  const page = await open(t)
  const picked = await pick(page, '#tile1')
  const scope = (name) => picked.layers.find((l) => l.name.includes(name)).id
  const whole = scope('整块')
  const select = (id) =>
    page.evaluate((id) => {
      const pick = selection.layer(id)
      return [
        pick.layerId,
        match(pick.fingerprint),
        pick.layers,
        freeze(pick.fingerprint).expected.length,
      ]
    }, id)
  for (const [id, indices] of [
    [whole, [0, 1, 2, 3, 4, 5]],
    [scope('第1行整行'), [0, 1, 2]],
    [scope('第2列整列'), [1, 4]],
    [picked.layerId, [1]],
  ]) {
    assert.deepEqual(await select(id), [
      id,
      indices.map((index) => 'tile' + index),
      picked.layers,
      indices.length,
    ])
  }
  const [selectionHint, reference] = await page.evaluate(
    ([active, other]) => {
      const result = selection.discover('前两个卡位', false, active, other)
      return [result.selection, result.reference].map(
        (hint) => result.elements.find((e) => e.id === hint.id).name,
      )
    },
    [picked.layerId, whole],
  )
  assert.match(selectionHint, /第1行第2列/)
  assert.match(reference, /右侧的 6 张/)
  await page.locator('#tile0').evaluate((el) => el.replaceWith(el.cloneNode(true)))
  await assert.rejects(select(whole), /STALE_ELEMENT/)
  assert.equal(
    await page.evaluate((id) => selection.discover('test', false, undefined, id).reference, whole),
    undefined,
  )
  assert.deepEqual((await select(picked.layerId))[1], ['tile1'])
})

test('点击真正卡片间隙时高亮并选中连续整块，左右镜像均可，局部已有屏蔽时拒绝扩大', async (t) => {
  for (const mirror of [false, true]) {
    const page = await open(t, mirror)
    const left = mirror ? 0 : 420
    await page.evaluate(() => selection.pick())
    await page.mouse.move(left + 205, 50)
    await page.waitForFunction(
      (x) => JSON.stringify(boxes()) === JSON.stringify([[x + 'px', '0px', '620px', '234px', '']]),
      left,
    )
    await page.mouse.click(left + 205, 50)
    const picked = await page.evaluate(() => events.at(-1))
    assert.equal(picked.type, 'capture.picked')
    assert.equal(picked.payload.candidates[0].count, 6)
    assert.equal(picked.payload.fingerprint.target.layoutGroup.side, mirror ? 'left' : 'right')
    assert.deepEqual(await page.evaluate((fp) => match(fp), picked.payload.fingerprint), [
      'tile0',
      'tile1',
      'tile2',
      'tile3',
      'tile4',
      'tile5',
    ])
    await page.evaluate(() => {
      const fp = resolve(discover().find((item) => item.name.includes('第1行第2列'))).picks[0]
        .fingerprint
      guards.preview(fp)
    })
    await page.waitForFunction(() => guards.blocked(document.querySelector('#tile1')))
    const third = await pick(page, '#tile2')
    assert.ok(third.layers.every((l) => !l.name.includes('整块') && !l.name.includes('第1行整行')))
    await page.evaluate(() => {
      events.length = 0
      selection.pick()
    })
    await page.mouse.click(left + 205, 50)
    assert.equal(await page.evaluate(() => events[0].type), 'capture.error')
  }
})

test('同一视觉网格内精确合并指定卡位，前 N 必须是正确前缀，非连续集合分开绘制', async (t) => {
  const page = await open(t)
  const result = await page.evaluate(() => {
    const items = discover()
    const id = (name) => items.find((item) => item.name.includes(name)).id
    const get = (ids, intent = '指定位置') => selection.resolve([{ name: '选择卡位', ids }], intent)
    const first = id('第1行第1列'),
      second = id('第1行第2列'),
      last = id('第2行第3列')
    const whole = items[0].id
    const row = id('第1行整行'),
      column = id('第1列整列')
    const prefix = '前两个卡位'
    const pick = get([second, first], prefix).picks[0]
    const mixed = get([row, column]).picks[0]
    const scattered = get([last, first]).picks[0]
    const chosen = selection.discover('当前组合', false, scattered.layerId)
    const normalized = get([row, id('第2行整行')]).picks[0]
    const mismatch = [[whole], [row], [first], [second, last], [first, second, last]].map(
      (ids) => get(ids, prefix).picks.length,
    )
    const replay = resolve(chosen.elements.find((item) => item.id === chosen.selection.id)).picks[0]
    session.preview(scattered)
    return {
      cells: pick.fingerprint.target.layoutGroup.cells,
      firstTwo: match(pick.fingerprint),
      mismatched: mismatch,
      whole: normalized.fingerprint.target.layoutGroup,
      overlap: match(mixed.fingerprint),
      selected: match(replay.fingerprint),
      snap: freeze(scattered.fingerprint).expected.length,
    }
  })
  assert.deepEqual(result.cells, [
    { row: 1, column: 1 },
    { row: 1, column: 2 },
  ])
  assert.deepEqual(result.firstTwo, ['tile0', 'tile1'])
  assert.deepEqual(result.mismatched, [0, 0, 0, 0, 0])
  assert.deepEqual(result.whole, { anchorCss: 'section.hero', side: 'right', rows: 2, columns: 3 })
  assert.deepEqual(result.overlap, ['tile0', 'tile1', 'tile2', 'tile3'])
  assert.deepEqual(result.selected, ['tile0', 'tile5'])
  assert.equal(result.snap, 2)
  await page.waitForFunction(() => boxes().length === 2)
  assert.deepEqual(await page.evaluate(() => boxes().map((b) => b[2])), ['200px', '200px'])
})

test('不同大图的卡位、普通控件与组合编号不能混为一条，原参照仍需存活', async (t) => {
  const page = await open(t)
  const checks = await page.evaluate(() => {
    const shelf = document.querySelector('#shelf')
    const other = shelf.cloneNode(true)
    shelf.style.cssText = other.style.cssText =
      'display:grid;width:1040px;grid-template-columns:repeat(5,200px);gap:10px;grid-auto-rows:112px'
    other.id = 'second-shelf'
    for (const el of other.querySelectorAll('[id]')) el.id = 'second-' + el.id
    shelf.after(other)
    const { elements } = selection.discover('右侧卡组')
    const options = elements.filter((e) => e.name.includes('第1行第1列'))
    const ordinary = elements.find((e) => e.role === 'link')
    const refs = options.map((e) => e.id)
    const resolve = (ids, ref) => selection.resolve([{ name: '所选项', ids }], '', undefined, ref)
    const current = resolve([refs[0]]).picks[0]
    const before = [resolve(refs).picks.length, resolve([refs[0], ordinary.id]).picks.length]
    document.querySelector('#tile0').replaceWith(document.querySelector('#tile0').cloneNode(true))
    let after
    try {
      resolve([refs[1]], current.layerId)
    } catch (e) {
      after = e.message
    }
    return [before, after]
  })
  assert.deepEqual(checks, [[0, 0], 'STALE_REFERENCE'])
})
