const page = (brand, heading, body) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><title>${heading} · ${brand}</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f3f6fb;color:#1c2e48;font:16px/1.5 "Microsoft YaHei",sans-serif}
header{background:#192c4a;color:#fff;padding:16px 56px;display:flex;justify-content:space-between;align-items:center}
header span{font-size:14px;color:#d5deed}
main{max-width:1024px;margin:18px auto}
h1,h2,p{margin:0}h1{font-size:24px;margin-bottom:14px}h2{font-size:19px}
section{border:1px solid #dae3f2;border-radius:14px;margin:12px 0;background:white;padding:18px 22px}
.row{display:flex;align-items:center;justify-content:space-between;gap:10px}
button,a{font:inherit;color:#244fc4;text-decoration:none;cursor:pointer}
button{background:#eef3ff;border:1px solid #d4e0fd;border-radius:8px;padding:5px 16px}
.grid{display:grid;grid-template-columns:repeat(5,1fr);gap:14px;margin-top:10px}
.grid a{display:block;color:#233650;font-size:15px}
.grid b{display:block;padding:9px 16px;font-size:26px;color:white;border-radius:8px;margin-bottom:6px;background:linear-gradient(120deg,#365da7,#65aed0)}
.grid a:nth-child(even) b{background:linear-gradient(120deg,#ad4073,#ea9564)}
table{width:100%;border-collapse:collapse;margin-top:14px;text-align:left}
td,th{padding:9px 14px;border-bottom:1px solid #e5ebf5}
th{background:#f3f6fb;font-weight:500;color:#465c79}
td:last-child,th:last-child{text-align:right}
.tools{display:flex;gap:14px;background:#f2f6fc;border-radius:12px;padding:16px;margin:18px 0}
.tools button{background:white;padding:12px;display:grid;place-items:center}
.tools svg{width:30px;height:30px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round}
article{max-width:700px;margin:30px auto;padding:30px;background:#fafbff}
p{color:#516680;margin-top:10px}
</style></head><body><header><strong>${brand}</strong><span>个人工作区　 /　 ${heading}</span></header>
<main><h1>${heading}</h1>${body}</main></body></html>`

function board(title, titles, group) {
  return `<section><div class="row"><h2>${title}</h2><a href="/lists/${group}">查看全部</a></div>
  <div class="grid">${titles.map((name, i) => `<a href="/play/${group}/${i + 1}"><b>${i + 1}</b>${name}</a>`).join('')}</div></section>`
}

function table(labels, rows) {
  return `<table><thead><tr>${labels.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>
  ${rows.map((row) => `<tr>${row.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}
  </tbody></table>`
}

function report(title, items) {
  return `<section><div class="row"><h2>${title}</h2><button>导出</button></div>
  ${table(['月份', '项目', '数量', '金额'], items)}</section>`
}

const toolbar = [
  'M5 12h14 M12 5v14',
  'M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5',
  'M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.9L12 18l-6.2 3.1L7 14.2l-5-4.9 6.9-1Z',
  'M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7',
  'M8 8V3h8v5 M6 17H3V8h18v9h-3 M7 14h10v7H7Z M17 11h1',
]
  .map((d) => `<button><svg viewBox="0 0 24 24"><path d="${d}"/></svg></button>`)
  .join('')

function team(name, items) {
  return `<section><h2>${name}</h2>
  ${table(
    ['成员', '角色', '状态', '操作'],
    items.map((row) => [...row, '<button>编辑</button> <button>移除</button>']),
  )}</section>`
}

module.exports = [
  {
    id: 'x1',
    name: '相邻榜单中的完整模块',
    url: 'https://media.example.test/shows/',
    html: page(
      '青禾放映厅',
      '发现作品',
      board('番剧新作榜', ['海上春声', '蜂鸟日记', '弦外', '溪边小馆', '鸣钟街'], 1) +
        board('番剧热播榜', ['星河渡口', '焰火手记', '晚风遇见你', '夏夜灯塔', '面包星球'], 2) +
        board('电影热播榜', ['北方列车', '旧日纸船', '梦的潮汐', '电台十点', '午后风铃'], 3),
    ),
    instruction:
      '屏蔽整个番剧热播榜模块，标题、查看全部和下面的卡片一起算一个区域。其他榜单照常使用。',
    status: 'found',
    expected: ['main > section:nth-of-type(2)'],
  },
  {
    id: 'x2',
    name: '两个同名导出按钮，范围未说明',
    url: 'https://reports.example.test/monthly',
    html: page(
      '柏舟报表',
      '月度收支',
      report('收入明细', [
        ['一月', '订阅服务', 21, '¥ 2,100'],
        ['二月', '订阅服务', 33, '¥ 3,300'],
      ]) +
        report('支出明细', [
          ['一月', '场地租用', 1, '¥ 1,200'],
          ['二月', '场地租用', 1, '¥ 1,200'],
        ]),
    ),
    instruction: '只屏蔽一个“导出”按钮，另一个要保留。',
    status: 'clarify',
    expected: [],
  },
  {
    id: 'x3',
    name: '无文字图标工具栏',
    url: 'https://paper.example.test/files/113',
    html: page(
      '松石文档',
      '文件预览',
      `<section><h2>春季旅行计划.pdf</h2><div class="tools">${toolbar}</div>
    <article><h2>春日行程</h2><p>第一天　乘车抵达山麓，下午游览植物园。</p><p>第二天　沿湖骑行，傍晚到栈桥看日落。</p></article></section>`,
    ),
    instruction: '屏蔽文件工具栏中画着垃圾桶的那个按钮。',
    status: 'found',
    expected: ['.tools > button:nth-of-type(4)'],
  },
  {
    id: 'x4',
    name: '多分组与行内双重条件',
    url: 'https://office.example.test/members',
    html: page(
      '星桥协作',
      '成员管理',
      team('设计组', [
        ['林杉', '普通成员', '已启用'],
        ['米琦', '管理员', '已启用'],
        ['文熙', '普通成员', '已停用'],
        ['罗初', '普通成员', '已启用'],
      ]) +
        team('运营组', [
          ['叶岚', '普通成员', '已启用'],
          ['贺丰', '普通成员', '已停用'],
          ['陈冉', '管理员', '已启用'],
          ['方思', '普通成员', '已启用'],
        ]),
    ),
    instruction:
      '只屏蔽运营组里状态为已启用的普通成员的移除按钮。管理员、已停用的成员和其他组都不受影响。',
    status: 'found',
    expected: [
      'main section:nth-of-type(2) tbody tr:is(:nth-child(1),:nth-child(4)) button:last-child',
    ],
  },
]
