/**
 * 本文件职责：
 * 定义虚构电商商家后台（“青岚小店”）的订单管理与商品管理合成 HTML 页面，
 * 以及 5 个无点选盲测用例（`o1`–`o5`）。
 *
 * 在本地验证/回归测试中的作用：
 * 由 `src/blind/index.ts` 加载汇总，供离线盲测回归与模型评测覆盖常见表格后台场景：
 * 整列操作与同名干扰排除、按行状态条件筛选、按订单号精确定位、缺省按钮识别以及跨区域改价聚合。
 * 注意：仅有生成的 HTML、URL 与自然语言指令用于模型输入，标准答案选择器（`expected`）严禁传给模型。
 */

// 虚构商品名称表，循环填充至订单列表并构成商品管理表格行。
const products = [
  '春山帆布袋',
  '云海随行杯',
  '夜航小台灯',
  '花溪笔记本',
  '远岸置物架',
  '山间折叠椅',
]

/**
 * 构建“青岚小店”商家后台统一壳层 HTML 文档（含内联样式、顶部导航栏与主容器）。
 *
 * @param title - 页面二级模块标题（如“订单管理”或“商品管理”）。
 * @param main - 注入 `<main>` 区域的主体 HTML 片段。
 * @returns 完整可独立加载的静态 HTML 文档字符串。
 */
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

// 20 笔模拟订单的状态序列，其中第 2/4/6/9/12/14/17/20 行为“未发货”，供条件筛选用例 `o2` 校验。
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

// 订单管理页 HTML：顶部包含带同名“删除”按钮的常用筛选方案横幅（`<aside>`）作为干扰项。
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

// 商品管理页 HTML：同时提供顶栏“批量调整售价”与表格各行“修改售价”两处改价入口，以及无关的价格记录/改库存按钮。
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

// 订单类用例复用的虚拟页面地址与 HTML 快照。
const orderPage = { url: 'https://shop.example.test/orders?view=all', html: orders }

module.exports = [
  // o1：校验整列同类按钮命中，并排除表格外 `<aside>` 中同名“删除”干扰项。
  {
    id: 'o1',
    name: '整列删除与同名干扰',
    ...orderPage,
    instruction: '屏蔽订单列表中每一行的删除按钮，保留常用筛选方案的删除功能。',
    status: 'found',
    expected: ['table tbody tr td.actions button:nth-of-type(2)'],
  },
  // o2：校验基于行内状态列（“未发货”）的条件筛选，并将全部 8 个匹配行归入同一条件分组（`combine: true`）。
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
  // o3：校验按特定订单号（第 17 行 QL-5127）唯一定位单个按钮。
  {
    id: 'o3',
    name: '指定订单的单个按钮',
    ...orderPage,
    instruction: '仅屏蔽订单 QL-5127 这一行的查看详情按钮。',
    status: 'found',
    expected: ['table tbody tr:nth-child(17) td.actions button:first-child'],
  },
  // o4：校验页面不存在“申请退款”按钮时必须返回 `absent` 且不强行误选其他按钮。
  {
    id: 'o4',
    name: '当前页没有退款入口',
    ...orderPage,
    instruction: '屏蔽当前订单列表里的申请退款按钮。',
    status: 'absent',
    expected: [],
  },
  // o5：校验跨工具栏与表格列同时捕获所有改价入口，保留查看价格走势和修改库存按钮。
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
