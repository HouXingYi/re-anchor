/**
 * @file 页面结构层级构建（`addStructure`）、空壳剪除、单/跨文档截断（`shortlist`）及元素反复用失效测试。
 *
 * 上下游位置：
 * - 上游：由 `pnpm --filter @re-anchor/extension run test` 经 `node --test` 执行。
 * - 下游：打包 `src/discovery/discovery.ts` 与 `src/protocol/wire.ts` 并在真实 DOM 上验证：
 *   地标/推断区域层级无环、同尺寸空壳去重、横向滚动分类栏排除相邻广告、300 项预算裁剪不留悬空 `parentId`
 *   以及列表行文本复用后旧编号立即失效。
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'

// 在真实 DOM 中直接验证发布版元素索引与两阶段预算截断逻辑，不依赖外部网页。
let browser, bundle
/** 打包元素索引与 `shortlist` 截断函数并启动 Chromium。 */
before(async () => {
  const result = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
      contents: `
        import { pageElements } from './discovery/discovery'
        import { shortlist } from './protocol/wire'
        window.index = pageElements('12-34-56', el => el.hasAttribute('data-blocked'))
        window.shortlist = shortlist
      `,
    },
    platform: 'browser',
    bundle: true,
    write: false,
  })
  bundle = result.outputFiles[0].text
  browser = await chromium.launch()
})
after(() => browser?.close())

/** 创建 1200×800 合成视口页面并注入待测脚本。 */
async function fixture(t, markup) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  t.after(() => page.close())
  await page.setContent('<!doctype html><style>body{margin:0}</style>' + markup)
  await page.addScriptTag({ content: bundle })
  return page
}

/**
 * 断言发现结果满足树形层级不变量：所有 `id` 唯一、每个 `parentId` 均指向存在的 `region` 节点且无环。
 *
 * @param elements 发现或截断后的元素列表
 */
function checkHierarchy(elements) {
  const byId = new Map(elements.map((e) => [e.id, e]))
  assert.equal(byId.size, elements.length)
  for (const el of elements) {
    const seen = new Set([el.id])
    for (let id = el.parentId; id; id = byId.get(id).parentId) {
      assert.equal(byId.get(id)?.kind, 'region')
      assert.ok(!seen.has(id))
      seen.add(id)
    }
  }
}

test('自定义横幅、内嵌工具栏及分类导航具有不同范围，省略同尺寸包装与敏感控件', async (t) => {
  const page = await fixture(
    t,
    `
 <style>
 .shell, .banner, .buttons, .tabs{height:56px;display:flex;align-items:center;justify-content:space-between}
 .banner{width:100%} .buttons{width:280px} .tabs{width:650px;margin-left:200px}
 </style>
 <div class="shell">
  <app-header class="banner" role="banner">
    <a href="/">站点首页</a>
    <div class="buttons" role="toolbar" aria-label="个人设置"><button>消息</button><button>账户</button></div>
    <a href="/start">注册</a>
    <input type="file" hidden aria-label="保密入口">
  </app-header>
 </div>
 <div role="tablist" class="tabs"><button role="tab">探索</button><button role="tab">日报</button></div>
 <aside><nav aria-label="侧栏"><a href="/home">首页</a><a href="/topics">话题</a></nav></aside>`,
  )
  const { elements } = await page.evaluate(() => window.index.discover('限制顶部导航'))
  checkHierarchy(elements)
  const bar = elements.find((e) => e.role === 'banner')
  assert.equal(bar.kind, 'region')
  assert.equal(
    elements.filter((e) => e.rect.x === 0 && e.rect.y === 0 && e.rect.width === 1200).length,
    1,
  )
  assert.equal(bar.name, '页眉')
  assert.match(bar.context, /首页/)
  assert.doesNotMatch(JSON.stringify(elements), /保密入口/)
  const tools = elements.find((e) => e.role === 'toolbar')
  const tabs = elements.find((e) => e.role === 'tablist')
  assert.equal(tabs.name, '分类栏')
  assert.equal(tools.parentId, bar.id)
  assert.equal(elements.find((e) => e.name === '账户').parentId, tools.id)
  assert.equal(elements.find((e) => e.name === '探索').parentId, tabs.id)
  assert.equal(
    elements.find((e) => e.name === '首页').parentId,
    elements.find((e) => e.role === 'navigation').id,
  )
  assert.equal(
    await page.evaluate((id) => window.index.lookup(id, true)?.localName, bar.id),
    'app-header',
  )
})

test('没有地标时识别横向区域，二次探索补出小分组，避免把整页或隐藏容器列入候选', async (t) => {
  const page = await fixture(
    t,
    `
 <style>.rowbox,.tools{display:flex;justify-content:space-between;align-items:center}.rowbox{height:70px}.tools{width:190px}</style>
 <app-layout style="display:block;min-height:100vh">
  <custom-tools class="rowbox"><button>主页</button><input aria-label="查找">
    <div class="tools"><button>打印</button><button>下载</button></div></custom-tools>
  <div hidden><button>隐藏按钮</button></div><div data-blocked class="rowbox"><button data-blocked>受限</button><button data-blocked>受限</button></div>
  <button>继续</button>
 </app-layout>`,
  )
  const [ordinary, expanded] = await page.evaluate(() =>
    [false, true].map((explore) => window.index.discover('屏蔽工具栏', explore).elements),
  )
  checkHierarchy(ordinary)
  checkHierarchy(expanded)
  const areas = ordinary.filter((e) => e.kind === 'region')
  assert.equal(areas.length, 1)
  assert.equal(areas[0].rect.width, 1200)
  assert.equal(ordinary.find((e) => e.name === '主页').parentId, areas[0].id)
  const subgroup = expanded.find((e) => e.kind === 'region' && e.rect.width === 190)
  assert.equal(expanded.find((e) => e.name === '下载').parentId, subgroup.id)
  assert.equal(
    subgroup.parentId,
    expanded.find((e) => e.kind === 'region' && e.rect.width === 1200).id,
  )
})

test('元素名称变化、跨组移动使旧证据失效，父区域可容忍非身份文本变化', async (t) => {
  const page = await fixture(
    t,
    `
 <header><button>操作</button><button>状态</button></header>
 <footer><button>账户</button><button>设置</button></footer>`,
  )
  const result = await page.evaluate(() => {
    const { elements } = window.index.discover('屏蔽操作')
    const button = elements.find((e) => e.name === '操作')
    const status = elements.find((e) => e.name === '状态')
    document.querySelector('button+button').textContent = '新状态'
    const area = window.index.lookup(button.parentId, true)
    document.querySelector('footer').append(document.querySelector('button'))
    return [
      area?.localName,
      !!window.index.lookup(status.id, true),
      !!window.index.lookup(button.id, true),
    ]
  })
  assert.deepEqual(result, ['header', false, false])
})

test('点选层级提供当前文档的锚点，节点内容更换或移除时停止沿用', async (t) => {
  const page = await fixture(
    t,
    '<article><button>首次选择</button><button>独立按钮</button></article>',
  )
  const result = await page.evaluate(() => {
    const picked = document.querySelector('button')
    const layer = window.index.remember(picked)
    const original = window.index.discover('屏蔽刚点的按钮', false, layer)
    picked.textContent = '替换后的按钮'
    const replaced = window.index.discover('屏蔽刚点的按钮', false, layer).selection
    picked.remove()
    const removed = window.index.discover('屏蔽刚点的按钮', false, layer).selection
    return {
      name: original.selection?.name,
      correctCandidate: original.elements.find((item) => item.id === original.selection?.id)?.name,
      newId: original.selection?.id !== layer,
      replaced,
      removed,
    }
  })
  assert.deepEqual(result, {
    name: '首次选择',
    correctCandidate: '首次选择',
    newId: true,
    replaced: undefined,
    removed: undefined,
  })
})

test('单文档和跨文档截断后所有父编号都可用，优先保留明确要求的目标', async (t) => {
  const page = await fixture(
    t,
    '<header><a href="/">网站</a><button>用户</button></header>' +
      '<button>更多</button>'.repeat(340) +
      '<div role="toolbar"><button>打印明细</button><button>导出</button></div>',
  )
  const { doc, merged } = await page.evaluate(() => {
    const doc = window.index.discover('屏蔽打印明细').elements
    const others = Array.from({ length: 299 }, (_, i) => ({
      ...doc[0],
      id: 'external-' + i,
      name: '打印明细',
    }))
    return { doc, merged: window.shortlist([...others, ...doc], '屏蔽打印明细') }
  })
  for (const list of [doc, merged]) {
    checkHierarchy(list)
    assert.equal(list.length, 300)
    assert.ok(list.some((item) => item.role === 'button' && item.name === '打印明细'))
  }
})

test('大页面的本地与跨文档候选预算均保留本轮点选的控件', async (t) => {
  const page = await fixture(
    t,
    '<button>详情</button>'.repeat(340) + '<button id="picked">本轮选中</button>',
  )
  const { doc, merged, id } = await page.evaluate(() => {
    const layer = window.index.remember(document.querySelector('#picked'))
    const { elements: doc, selection } = window.index.discover('屏蔽刚点的详情', false, layer)
    const others = Array.from({ length: 300 }, (_, i) => ({
      ...doc[0],
      id: 'external-' + i,
    }))
    return {
      doc,
      merged: window.shortlist([...others, ...doc], '屏蔽刚点的详情', selection?.id),
      id: selection?.id,
    }
  })
  assert.ok(id)
  for (const list of [doc, merged]) {
    checkHierarchy(list)
    assert.equal(list.length, 300)
    assert.equal(list.find((item) => item.id === id)?.name, '本轮选中')
  }
})

test('只有子控件和容器几何位置吻合时才推断整栏，固定页眉和侧栏不会拼成第二行', async (t) => {
  const page = await fixture(
    t,
    `
    <div style="margin-top:56px;height:176px">
      <header style="position:fixed;top:0;left:0;right:0;display:flex;justify-content:space-between">
        <button>菜单</button><input aria-label="搜索"><button>账户</button>
      </header>
      <aside style="position:fixed;top:56px;left:0;width:200px;height:100vh;display:grid">
        <button>推荐</button><button>设置</button>
      </aside>
    </div>`,
  )
  const elements = await page.evaluate(() => window.index.discover('屏蔽顶部导航').elements)
  assert.deepEqual(
    elements.filter((e) => e.kind === 'region').map((e) => e.role),
    ['banner', 'complementary'],
  )
})

test('横向滚动的分类栏保留所有选项，排除相邻广告、切换控件及空壳', async (t) => {
  for (const explicit of [true, false]) {
    const page = await fixture(
      t,
      `
    <style>
    header,category-row{display:flex;align-items:center;height:56px;justify-content:space-between}
    .clip{overflow-x:auto;width:620px}
    category-row{width:max-content}
    category-row button{width:135px;height:32px}
    </style>
    <header><button>菜单</button><input aria-label="搜索"><button>登录</button></header>
    <div style="display:flex;justify-content:space-between;align-items:center;height:56px">
      <a href="/other">商业推广</a>
      <div class="clip" ${explicit ? 'role="tablist"' : ''}>
        <category-row ${explicit ? 'role="tablist"' : ''}>
          ${['推荐', '创业', '数码', '艺术', '户外', '生活', '旅行'].map((caption, i) => '<button aria-selected="' + (i === 0) + '" ' + (explicit ? 'role="tab"' : '') + '>' + caption + '</button>').join('')}
        </category-row>
      </div>
      <button>向后滚动</button>
    </div>`,
    )
    const { elements, tag } = await page.evaluate(() => {
      const { elements } = window.index.discover('屏蔽第二排分类栏')
      const id = elements.find((e) => e.name === '旅行').parentId
      return { elements, tag: id && window.index.lookup(id, true)?.localName }
    })
    checkHierarchy(elements)
    assert.equal(tag, 'category-row')
    const areas = elements.filter((e) => e.kind === 'region')
    assert.equal(areas.length, 2)
    const tabs = areas.find((e) => e.role !== 'banner')
    assert.match(tabs.context, /分类.*7 个控件.*旅行/)
    assert.equal(elements.filter((e) => e.parentId === tabs.id).length, 7)
    assert.equal(elements.find((e) => e.name === '商业推广').parentId, undefined)
  }
})

test('区域文案仅来自可见名称，列表复用时旧行内的工具栏编号失效', async (t) => {
  const page = await fixture(
    t,
    `
   <ul><li>甲部门
    <div role="toolbar"><h2 hidden>隐藏备注</h2><button>查看</button><button>调整</button></div>
   </li></ul>`,
  )
  const result = await page.evaluate(() => {
    const { elements } = window.index.discover('屏蔽甲部门的工具栏')
    const tools = elements.find((e) => e.role === 'toolbar')
    const previous = window.index.lookup(tools.id, true)
    document.querySelector('li').firstChild.data = '乙部门'
    return [tools.name, !!previous, !!window.index.lookup(tools.id, true)]
  })
  assert.deepEqual(result, ['工具栏', true, false])
})
