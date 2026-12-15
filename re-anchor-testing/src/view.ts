import { Stage, versions, primaryOrder, productKeys, orderNumbers, type PageState } from './state'

const titles: Record<string, string> = {
  'CB-201': '编织快充线 · 2 m',
  'CH-065': '氮化镓充电器 · 65 W',
  'PO-110': '便携电源 · 10000 mAh',
  'AD-008': '多功能转接头',
}

function button(key: string, name: string, attrs = '') {
  return `<button type="button" data-act="${key}" ${attrs}>${name}</button>`
}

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

function goods(scenario: string) {
  const keys = productKeys(scenario)
  const rows = keys.map((key, index) => productRow(key, index, scenario)).join('')
  return `<section data-package="package-1">
    ${!keys.length ? '<p class="empty">暂无商品</p>' : ''}
    ${rows}
  </section>`
}

function orderRow(number: string, { stage, selected }: PageState) {
  const id = 'SO-20261128-' + number
  const showDetails = stage === Stage.Menu && selected === id
  return `<div class="row" data-order="${id}"><b>${id}</b><span>${stage ? '待发货' : '待审核'}</span>
    <div>${button('more', '更多', `data-order-id="${id}"`)}
    ${showDetails ? button('details', '查看详情') : ''}</div></div>`
}

function drawer({ stage, scenario, selected }: PageState, showGoods: boolean) {
  if (stage < Stage.Detail) return ''
  const address = button('address', '编辑', scenario === 'collision' ? 'class="item-edit"' : '')
  return `<aside>
    <div class="row"><b>订单详情</b><span>${selected}</span>${button('close', '关闭')}</div>
    <div class="address-card row"><span>收货信息</span><span>示例地址</span>${address}</div>
    ${button('package', '包裹明细', stage >= Stage.Packages ? 'class="active"' : '')}
    ${stage >= Stage.Packages ? button('expand', '包裹 01') : ''}
    <div id="goods">${showGoods && scenario !== 'async' ? goods(scenario) : ''}</div>
  </aside>`
}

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
  if (scenario === 'async')
    setTimeout(() => {
      if (slot.isConnected) slot.innerHTML = goods(scenario)
    }, 330)
  if (state.shadow) {
    slot.replaceChildren()
    const host = document.createElement('div')
    host.className = 'inner'
    slot.attachShadow({ mode: 'open' }).append(host)
    host.attachShadow({ mode: 'open' }).innerHTML =
      '<style>' + document.querySelector('style')!.textContent + '</style>' + goods(scenario)
  }
}
