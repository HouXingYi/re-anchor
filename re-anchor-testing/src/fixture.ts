// A self-contained, deterministic operations site. No answer keys or access to the extension.
const query = new URLSearchParams(location.search)
const options:Record<string,string>={baseline:'初始版本',reorder:'商品换序',growth:'新增商品',drift:'样式改名',collision:'同数错配',
  redesign:'结构改版',duplicate:'同名歧义',deleted:'指定商品删除',empty:'列表空态',async:'异步加载',missing:'指定订单消失'}
const hasSwitcher=location.pathname==='/'&&!query.has('case')&&!query.has('test')&&!query.has('ready')
const scenario = query.get('case') || (hasSwitcher && localStorage.getItem('fixtureVersion')) || 'baseline'
const switcher=hasSwitcher?'<label>模拟版本 <select aria-label="模拟版本" id="version">'+Object.keys(options).map(k=>
  '<option value="'+k+'" '+(scenario===k?'selected':'')+'>'+options[k]+'</option>').join('')+'</select></label>':''
document.addEventListener('change',event=>{
  const el=event.target
  if(hasSwitcher&&el instanceof HTMLSelectElement&&el.id==='version'&&Object.hasOwn(options,el.value)){
    localStorage.setItem('fixtureVersion',el.value)
    location.reload()
  }
})
let phase = query.get('ready') === '1' ? 7 : 0
const order = 'SO-20261128-1042'
let selected = order
const titles: Record<string,string> = {
  'CB-201':'编织快充线 · 2 m','CH-065':'氮化镓充电器 · 65 W',
  'PO-110':'便携电源 · 10000 mAh','AD-008':'多功能转接头'
}
const log: string[] = []
function btn(key:string, name:string, attrs='') {
  return `<button type="button" data-act="${key}" ${attrs}>${name}</button>`
}
function goods() {
  const rev = scenario === 'redesign'
  let keys = ['CB-201','CH-065','PO-110']
  if (scenario === 'reorder') keys.reverse()
  if (scenario === 'growth') keys.push('AD-008')
  if (scenario === 'deleted') keys.shift()
  if (scenario === 'empty') keys = []
  if (scenario === 'load') keys = Array.from({length:1000},(_,i)=>'SKU-'+i)
  return `<section data-package="package-1">
  ${!keys.length ? '<p class="empty">暂无商品</p>':''}
  ${keys.map((key,i)=>{
    const changed = scenario === 'drift' || rev || (scenario === 'collision' && i === 2)
    const button=btn('edit','编辑',`class="${changed?'new-link':'item-edit'}" data-op="${rev?'manage-item':'edit-item'}"`)
    return `<article class="${rev?'sku-line':'product-row'}" data-item="${key}">
      <span class="icon">${String(i+1).padStart(2,'0')}</span>
      <div><b>${titles[key] || '测试商品'}</b><small>${key}</small></div>
      <span>× 1</span>${button}${scenario==='duplicate' && !i ? button:''}
    </article>`
  }).join('')}</section>`
}
function render() {
  const numbers = phase >=3 ? (scenario==='missing' ? ['1041','1043'] : scenario==='reorder'?['1042','1041','1043']:['1041','1042','1043']) : ['1038','1039','1040']
  const address = btn('address','编辑',scenario==='collision'?'class="item-edit"':'')
  const products = phase>=7 && selected===order
  document.body.innerHTML = `
  <header><strong>北岸 <em>履约中心</em></strong><span>测试环境 · 虚构数据</span>${switcher}${btn('reset','重置')}</header>
  <main><small>工作台　 /　 订单管理</small><h1>订单列表</h1>
  <nav>${btn('all','全部',!phase?'class="active"':'')}${btn('pending','待发货',phase?'class="active"':'')}${btn('store','北岸直营店',phase>=2?'class="active"':'')}</nav>
  <section><div class="row heading"><span>订单编号</span><span>状态</span><span>操作</span></div>
  ${numbers.map(n=>{const id='SO-20261128-'+n
    return `<div class="row" data-order="${id}"><b>${id}</b><span>${phase?'待发货':'待审核'}</span>
    <div>${btn('more','更多',`data-order-id="${id}"`)}
    ${phase===4 && selected===id?btn('details','查看详情'):''}</div></div>`
  }).join('')}</section>
  <footer>${btn('page1','1',phase<3?'class="active"':'')}${phase>=2?btn('page2','2',phase>=3?'class="active"':''):''}</footer>
  ${phase>=5?`<aside><div class="row"><b>订单详情</b><span>${selected}</span>${btn('close','关闭')}</div>
  <div class="address-card row"><span>收货信息</span><span>示例地址</span>${address}</div>
  ${btn('package','包裹明细',phase>=6?'class="active"':'')}
  ${phase>=6?btn('expand','包裹 01'):''}
  <div id="goods">${products && scenario!=='async'?goods():''}</div>
  </aside>`:''}<output></output></main>`
  let slot = document.getElementById('goods')
  if (slot && products && scenario==='async') setTimeout(()=>{if(slot?.isConnected)slot.innerHTML=goods()},330)
  if(slot && products && (scenario==='shadow' || query.has('shadow'))) {
    slot.replaceChildren()
    const host=document.createElement('div')
    host.className='inner'
    slot.attachShadow({mode:'open'}).append(host)
    host.attachShadow({mode:'open'}).innerHTML='<style>'+document.querySelector('style')!.textContent+'</style>'+goods()
  }
}
document.addEventListener('click',event=>{
  const target=event.composedPath().find(n=>n instanceof HTMLButtonElement) as HTMLButtonElement|undefined
  if(!target)return
  switch(target.dataset.act){
    case 'reset': case 'all':phase=0;break
    case 'pending':phase=1;break
    case 'store':phase=2;break
    case 'page1':phase=2;break
    case 'page2':case 'close':phase=3;break
    case 'more':selected=target.dataset.orderId!;phase=4;break
    case 'details':phase=5;break
    case 'package':phase=6;break
    case 'expand':phase=phase===7?6:7;break
    case 'edit':case 'address':{
      log.push(target.closest('article')?.getAttribute('data-item') || 'address')
      document.querySelector('output')!.textContent='已打开编辑 · '+log.at(-1)+'　累计 '+log.length+' 次'
      document.body.dataset.callbacks=JSON.stringify(log)
      return
    }
    default:return
  }
  render()
})
render()
