/**
 * 本文件职责：
 * 将合成履约站点的 `PageState` 渲染为完整的页面 DOM 结构，包括导航栏、版本切换器、
 * 订单列表、订单详情抽屉、包裹商品列表，以及异步延迟挂载与双层 Open Shadow DOM 结构。
 *
 * 在本地验证/回归测试中的作用：
 * 为不同变异场景（类名漂移、同数错配、结构改版、行内歧义、库存条件、空态、异步与 Shadow DOM）
 * 生成可控且稳定的合成 DOM 夹具，供浏览器脚本（`src/browser/fixture.ts`）和 Playwright 回归测试使用。
 */
import { Stage, versions, primaryOrder, productKeys, orderNumbers, type PageState } from './state'

// 预置虚构商品 SKU 到展示名称的映射表，压力场景（SKU-0..999）默认回退为“测试商品”。
const titles: Record<string, string> = {
  'CB-201': '编织快充线 · 2 m',
  'CH-065': '氮化镓充电器 · 65 W',
  'PO-110': '便携电源 · 10000 mAh',
  'AD-008': '多功能转接头',
}

/**
 * 生成带统一动作标识 `data-act` 的合成页面按钮 HTML 片段。
 *
 * @param key - 对应 `transition` 或点击监听器识别的动作标识。
 * @param name - 按钮可见文本。
 * @param attrs - 可选的额外 HTML 属性字符串（如 `class`、`data-op`、`data-order-id`）。
 * @returns `<button>` HTML 字符串。
 */
function button(key: string, name: string, attrs = '') {
  return `<button type="button" data-act="${key}" ${attrs}>${name}</button>`
}

/**
 * 渲染页头“模拟版本”下拉选择器；仅在自由浏览模式（`hasSwitcher === true`）下输出。
 *
 * @param state - 当前页面状态。
 * @returns 下拉选择器 HTML 字符串，非自由浏览模式下返回空字符串。
 */
function versionSelector({ hasSwitcher, scenario }: PageState) {
  if (!hasSwitcher) return ''
  const options = Object.entries(versions).map(
    ([key, name]) =>
      `<option value="${key}" ${scenario === key ? 'selected' : ''}>${name}</option>`,
  )
  return (
    '<label>模拟版本 <select aria-label="模拟版本" id="version">' +
    options.join('') +
    '</select></label>'
  )
}

/**
 * 渲染单行商品卡片，按场景注入特定的 DOM/属性变异。
 *
 * 场景变异说明：
 * - `drift`：按钮类名改为 `new-link`，但保留 `data-op="edit-item"` 与 `.product-row` 语义信号；
 * - `collision`：末行（`i === 2`）按钮改名，配合地址区混入 `.item-edit` 构造“数量相同但节点错误”的陷阱；
 * - `redesign`：行类名改为 `sku-line` 且 `data-op` 改为 `manage-item`，验证匹配器拒绝误判；
 * - `duplicate`：首行（`!i`）渲染两个完全相同的“编辑”按钮，验证行内歧义拦截；
 * - `stock`：输出具体库存数值 `[7, 13, 9]`，用于验证 `< 10` 的条件筛选。
 *
 * @param key - 商品业务键（写入 `data-item`）。
 * @param i - 商品在当前列表中的零基索引。
 * @param scenario - 当前激活的场景标识。
 * @returns `<article>` 商品行 HTML 字符串。
 */
function productRow(key: string, i: number, scenario: string) {
  const redesigned = scenario === 'redesign'
  const changed = scenario === 'drift' || redesigned || (scenario === 'collision' && i === 2)
  const edit = button(
    'edit',
    '编辑',
    `class="${changed ? 'new-link' : 'item-edit'}" data-op="${redesigned ? 'manage-item' : 'edit-item'}"`,
  )
  return `<article class="${redesigned ? 'sku-line' : 'product-row'}" data-item="${key}">
      <span class="icon">${String(i + 1).padStart(2, '0')}</span>
      <div><b>${titles[key] || '测试商品'}</b><small>${key}</small></div>
      <span class="stock">${scenario === 'stock' ? '库存 ' + [7, 13, 9][i] : '× 1'}</span>${edit}${scenario === 'duplicate' && !i ? edit : ''}
    </article>`
}

/**
 * 渲染 `package-1` 包裹商品区域；商品为空时输出显式空态节点 `.empty` 作为空态证据。
 *
 * @param scenario - 当前激活的场景标识。
 * @returns 包裹商品 `<section>` HTML 字符串。
 */
function goods(scenario: string) {
  const keys = productKeys(scenario)
  const rows = keys.map((key, index) => productRow(key, index, scenario)).join('')
  return `<section data-package="package-1">
    ${!keys.length ? '<p class="empty">暂无商品</p>' : ''}
    ${rows}
  </section>`
}

/**
 * 渲染订单列表中的单行订单记录。
 *
 * @param number - 四位订单尾号。
 * @param state - 当前页面状态（用于展示订单状态文案及控制“查看详情”按钮显隐）。
 * @returns 订单行 `<div>` HTML 字符串。
 */
function orderRow(number: string, { stage, selected }: PageState) {
  const id = 'SO-20261128-' + number
  const showDetails = stage === Stage.Menu && selected === id
  return `<div class="row" data-order="${id}"><b>${id}</b><span>${stage ? '待发货' : '待审核'}</span>
    <div>${button('more', '更多', `data-order-id="${id}"`)}
    ${showDetails ? button('details', '查看详情') : ''}</div></div>`
}

/**
 * 渲染右侧/下方订单详情面板，包含收货信息干扰项、包裹切换按钮及商品容器 `#goods`。
 *
 * @param state - 当前页面状态。
 * @param showGoods - 当前是否处于主订单的包裹展开态。
 * @returns `<aside>` 详情面板 HTML 字符串，未进入详情阶段时返回空字符串。
 */
function drawer({ stage, scenario, selected }: PageState, showGoods: boolean) {
  if (stage < Stage.Detail) return ''
  // 在 `collision` 场景下给地址区“编辑”按钮套上 `.item-edit` 类名，验证排除规则是否生效。
  const address = button('address', '编辑', scenario === 'collision' ? 'class="item-edit"' : '')
  return `<aside>
    <div class="row"><b>订单详情</b><span>${selected}</span>${button('close', '关闭')}</div>
    <div class="address-card row"><span>收货信息</span><span>示例地址</span>${address}</div>
    ${button('package', '包裹明细', stage >= Stage.Packages ? 'class="active"' : '')}
    ${stage >= Stage.Packages ? button('expand', '包裹 01') : ''}
    <div id="goods">${showGoods && scenario !== 'async' ? goods(scenario) : ''}</div>
  </aside>`
}

/**
 * 将当前页面状态完整重绘到 `document.body`，并按需处理异步延迟渲染与双层 Open Shadow DOM 挂载。
 *
 * @param state - 当前合成站点页面状态。
 */
export function render(state: PageState) {
  const { stage, selected, scenario } = state
  const showGoods = stage >= Stage.Expanded && selected === primaryOrder
  const rows = orderNumbers(state)
    .map((number) => orderRow(number, state))
    .join('')
  document.body.innerHTML = `
    <header><strong>北岸 <em>履约中心</em></strong><span>测试环境 · 虚构数据</span>
      ${versionSelector(state)}${button('reset', '重置')}
    </header>
    <main><small>工作台　 /　 订单管理</small><h1>订单列表</h1>
      <nav>
        ${button('all', '全部', !stage ? 'class="active"' : '')}
        ${button('pending', '待发货', stage ? 'class="active"' : '')}
        ${button('store', '北岸直营店', stage >= Stage.Store ? 'class="active"' : '')}
      </nav>
      <section><div class="row heading"><span>订单编号</span><span>状态</span><span>操作</span></div>
        ${rows}
      </section>
      <footer>
        ${button('page1', '1', stage < Stage.PageTwo ? 'class="active"' : '')}
        ${stage >= Stage.Store ? button('page2', '2', stage >= Stage.PageTwo ? 'class="active"' : '') : ''}
      </footer>
      ${drawer(state, showGoods)}<output></output>
    </main>`
  const slot = document.getElementById('goods')
  if (!slot || !showGoods) return
  // `async` 场景模拟 330ms 后接口返回再挂载商品列表，测试匹配器等待重试机制。
  if (scenario === 'async')
    setTimeout(() => {
      if (slot.isConnected) slot.innerHTML = goods(scenario)
    }, 330)
  // `shadow` 场景将商品列表移入 `#goods -> shadowRoot -> .inner -> shadowRoot` 双层开放组件内，并复制页面样式。
  if (state.shadow) {
    slot.replaceChildren()
    const host = document.createElement('div')
    host.className = 'inner'
    slot.attachShadow({ mode: 'open' }).append(host)
    host.attachShadow({ mode: 'open' }).innerHTML =
      '<style>' + document.querySelector('style')!.textContent + '</style>' + goods(scenario)
  }
}
