// Only generated HTML, URL and instruction are intended for model input.
const products = [
  '春山帆布袋',
  '云海随行杯',
  '夜航小台灯',
  '花溪笔记本',
  '远岸置物架',
  '山间折叠椅',
]

function page(title, main) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${title} · 青岚小店</title>
<style>
  * { box-sizing:border-box }
  body { margin:0; font:14px/1.35 "Microsoft YaHei",sans-serif; color:#172c42; background:#f1f5fa }
  header { padding:12px 26px; height:46px; background:#163555; color:#fff }
  header b { margin-right:42px; font-size:16px }
  main { margin:16px 24px }
  h1 { margin:0; font-size:21px }
  h2 { margin:0; font-size:15px }
  .bar,aside { display:flex; align-items:center; gap:18px; margin-bottom:12px }
  .bar { height:34px }
  aside { background:#e1eaf4; border-radius:8px; padding:7px 16px; color:#42566b }
  button { font:inherit; border:none; background:transparent; color:#1957c3; padding:2px 8px; border-radius:5px; cursor:pointer }
  .bar button { background:#fff; border:1px solid #ccd9eb; padding:5px 12px }
  .bar button:first-of-type,aside button { margin-left:auto }
  .bar button:last-child { color:white; background:#1957c3; border-color:#1957c3 }
  button.danger { color:#bb3854 }
  table { width:100%; border-spacing:0; background:#fff; border-radius:9px; overflow:hidden }
  th,td { padding:0 15px; height:31px; border-bottom:1px solid #e5ebf4; text-align:left; font-variant-numeric:tabular-nums }
  th { color:#485e78; background:#e1eaf4; height:36px }
  tbody th { color:#172c42; font-weight:500; background:none; height:31px }
  .catalog td,.catalog tbody th { height:58px }
  .actions { text-align:right; white-space:nowrap }
  .actions button { margin-left:14px }
</style></head><body>
<header><b>青岚小店</b>商家后台　/　${title}</header>
<main>${main}</main>
</body></html>`
}

const states = [
  '已发货',
  '未发货',
  '已完成',
  '未发货',
  '已取消',
  '未发货',
  '已发货',
  '已取消',
  '未发货',
  '已完成',
  '已完成',
  '未发货',
  '已发货',
  '未发货',
  '已发货',
  '已完成',
  '未发货',
  '已取消',
  '已完成',
  '未发货',
]

const orders = page(
  '订单管理',
  `
  <div class="bar"><h1>订单列表</h1><span>共 20 笔</span><button>导出订单</button></div>
  <aside><h2>常用筛选方案</h2><span>华东区本周订单</span><button class="danger">删除</button></aside>
  <table aria-label="订单列表">
    <thead><tr><th>订单号</th><th>商品</th><th>实付金额</th><th>状态</th><th class="actions">订单操作</th></tr></thead>
    <tbody>${states
      .map(
        (state, i) => `<tr>
      <th scope="row">QL-${5111 + i}</th>
      <td>${products[i % products.length]}</td>
      <td>¥${(29.9 + i * 3).toFixed(2)}</td>
      <td>${state}</td>
      <td class="actions"><button>查看详情</button><button class="danger">删除</button></td>
    </tr>`,
      )
      .join('')}</tbody>
  </table>`,
)

const catalog = page(
  '商品管理',
  `
  <div class="bar">
    <h1>在售商品</h1>
    <button>价格变更记录</button><button>批量改库存</button><button>批量调整售价</button>
  </div>
  <table class="catalog" aria-label="在售商品">
    <thead><tr><th>商品名称</th><th>售价</th><th>可用库存</th><th class="actions">商品操作</th></tr></thead>
    <tbody>${products
      .map(
        (name, i) => `<tr>
      <th scope="row">${name}</th><td>¥${(29.9 + i * 3).toFixed(2)}</td><td>${48 + i * 17}</td>
      <td class="actions"><button>修改售价</button><button>修改库存</button><button>查看价格走势</button></td>
    </tr>`,
      )
      .join('')}</tbody>
  </table>`,
)

const orderPage = { url: 'https://shop.example.test/orders?view=all', html: orders }
module.exports = [
  {
    id: 'o1',
    name: '整列删除与同名干扰',
    ...orderPage,
    instruction: '屏蔽订单列表中每一行的删除按钮，保留常用筛选方案的删除功能。',
    status: 'found',
    expected: ['table tbody tr td.actions button:nth-of-type(2)'],
  },
  {
    id: 'o2',
    combine: true,
    name: '按订单状态筛选',
    ...orderPage,
    instruction: '只屏蔽未发货订单的删除按钮，其他状态的订单照常操作。',
    status: 'found',
    expected: [2, 4, 6, 9, 12, 14, 17, 20].map(
      (n) => 'table tbody tr:nth-child(' + n + ') td.actions button:nth-of-type(2)',
    ),
  },
  {
    id: 'o3',
    name: '指定订单的单个按钮',
    ...orderPage,
    instruction: '仅屏蔽订单 QL-5127 这一行的查看详情按钮。',
    status: 'found',
    expected: ['table tbody tr:nth-child(17) td.actions button:first-child'],
  },
  {
    id: 'o4',
    name: '当前页没有退款入口',
    ...orderPage,
    instruction: '屏蔽当前订单列表里的申请退款按钮。',
    status: 'absent',
    expected: [],
  },
  {
    id: 'o5',
    name: '商品改价的批量与单项入口',
    url: 'https://shop.example.test/products/active',
    html: catalog,
    instruction: '把这个页面上所有能修改商品售价的按钮都屏蔽掉，查看价格和修改库存的功能保留。',
    status: 'found',
    expected: ['.bar button:last-child', 'table tbody tr td.actions button:first-child'],
  },
]
