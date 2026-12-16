import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'

let browser, bundle
before(async () => {
  const result = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
      contents: `
        import {compile,createDOMAdapter} from '@re-anchor/matcher'
        import {picker} from './picker'
        import {overlay} from './overlay'
        import {policyGuards} from './guards'
        import {snapshot} from './evidence'
        import {previewSession} from './preview'
        const attach = Element.prototype.attachShadow
        let shadow
        Element.prototype.attachShadow=function(init){return shadow=attach.call(this,init)}
        const display=overlay()
        Element.prototype.attachShadow=attach
        const adapter=createDOMAdapter(document)
        const guards=policyGuards(adapter,display,()=>{},()=>{})
        const session=previewSession(adapter,display,()=>{})
        const selection=picker('9-12-13',()=>{},()=>({origin:location.origin,pathPrefix:'/',roots:[]}),display.hover,adapter,guards.blocked)
        const discover=()=>selection.discover('大图旁的卡片').elements.filter(e=>e.context.startsWith('组合区域') || e.context.startsWith('按位置'))
        const resolve=item=>selection.resolve([{name:item.name,ids:[item.id]}],item.name)
        const match=fp=>{const result=adapter.query(compile(fp),'verify');return result.targets.map(ref=>adapter.resolve(ref).id)}
        const freeze=fp=>snapshot(adapter,fp)
        const boxes=()=>Array.from(shadow.children,el=>[el.style.left,el.style.top,el.style.width,el.style.height,el.textContent])
        Object.assign(window,{selection,guards,session,discover,resolve,match,freeze,boxes,compile})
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
    counts.push(match(fp).length, discover().length)
    return counts
  })
  assert.deepEqual(results, [6, 'stale', 6, 0, 0, 0, 0, 0])
})
