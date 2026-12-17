/**
 * 本文件职责：
 * 定义虚构视频播放页（“星海视频”）合成 HTML 页面以及 3 个无点选盲测用例（`v1`–`v3`）。
 *
 * 在本地验证/回归测试中的作用：
 * 由 `src/blind/index.ts` 加载汇总，重点检验在顶栏、视频操作栏、评论区与相关推荐卡片同时存在
 * 同名按钮（点赞、收藏、分享）时的区域隔离精度、多操作拆分组（`separate: true`）以及 URL 生效范围正则校验。
 */

// 虚构视频播放页完整 HTML：在 `<nav aria-label="视频操作栏">` 之外的顶栏、评论区和推荐栏均埋设同名按钮干扰项。
const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;font:16px/1.45 "Microsoft YaHei";color:#243344}
header,nav,.row{display:flex;align-items:center;gap:20px}
header{border-bottom:1px solid #dae1ea;padding:14px 50px}header b{color:#1674e2;font-size:20px}button{background:#f1f4f8;font:inherit;border:none;color:#465d7f;padding:6px 13px;border-radius:7px}
header span{flex:1}main{margin:18px 50px;display:grid;grid-template-columns: 700px 1fr;gap:30px}
h1,h2{font-size:21px;margin:10px 0}h2{font-size:18px}small{color:#718294}
.screen{height:280px;background:linear-gradient(120deg,#0b2852,#476595);color:#f4fbff;display:grid;place-items:center;margin:10px 0 12px;font-size:23px;border-radius:10px}
.row{justify-content:space-between;margin:15px 0;padding:13px 0;border-bottom:1px solid #e5eaf3}
aside section{padding:15px;background:#f8fafd;margin:12px 0;border-radius:12px}
nav{padding:7px 0 14px;border-bottom:1px solid #dae1ea}section>small{display:block}
</style><body>
<header><b>星海视频</b>首页　 探索　 番剧 <span></span><button>收藏</button><button>我的投稿</button></header>
<main><div>
<h1>我们的星空记录</h1><small>4 万播放　·　星野观察社</small>
<div class="screen">第 2 集　星轨</div>
<nav aria-label="视频操作栏"><button aria-label="点赞" title="点赞 (Q)">♡ 1418</button><button aria-label="投币">投币 183</button><button aria-label="收藏">收藏 548</button><button aria-label="分享">分享 275</button><button>举报</button></nav>
<section><h2>评论</h2>
<div class="row">雪原　拍得真好！ <div><button aria-label="点赞">♡ 51</button> <button>分享</button></div></div>
<div class="row">雨燕　期待下一集 <div><button aria-label="点赞">♡ 16</button> <button>分享</button></div></div>
</section></div>
<aside><h2>创作者</h2><div class="row">星野观察社<button>关注</button></div><h2>相关推荐</h2>
<section><b>冰川漫游</b><small>冰川工作室</small><div class="row"><button>收藏</button><button>分享</button></div></section>
<section><b>深海花园</b><small>海洋来信</small><div class="row"><button>收藏</button><button>分享</button></div></section>
</aside></main></body></html>`

// 三个视频用例共用的合成页面内容与带分 P 参数的虚拟播放页 URL。
const page = { html, url: 'https://video.example.test/video/BV1X9Z7T3C2N/?p=2&track=demo' }

module.exports = [
  // v1：校验仅选中视频操作栏下的“点赞”，不波及评论区的两个同名“点赞”按钮。
  {
    id: 'v1',
    name: '视频点赞与评论点赞',
    ...page,
    instruction: '我只想屏蔽视频下方的点赞按钮，不要影响评论区的点赞。',
    status: 'found',
    expected: ['nav button[aria-label="点赞"]'],
  },
  // v2：校验视频操作栏中四个语义不同的按钮必须拆分为 4 个独立分组（`separate: true`），且保留末位“举报”。
  {
    id: 'v2',
    separate: true,
    name: '四个独立操作',
    ...page,
    instruction: '把这条视频的点赞、投币、收藏和分享都屏蔽，其他地方保持原样。',
    status: 'found',
    expected: ['nav button:not(:last-child)'],
  },
  // v3：校验选中视频点赞的同时，生成的 URL 正则规则需精确匹配 BV/av 视频播放页及分 P，排除首页、番剧页与子路径。
  {
    id: 'v3',
    name: '普通视频范围与分 P',
    ...page,
    instruction:
      '我想在本站所有普通视频播放页（/video/ 下 BV 号或 av 数字编号，包括分 P）屏蔽视频的点赞。不要覆盖首页、番剧或其他域名。请一起修改网址范围。',
    status: 'found',
    expected: ['nav button[aria-label="点赞"]'],
    // `[待测 URL, 是否应当命中规则]` 正反用例集。
    urlTests: [
      ['https://video.example.test/video/BV1X9Z7T3C2N/?p=2&track=demo', true],
      ['https://video.example.test/video/BV1kX4y1d7RT', true],
      ['https://video.example.test/video/BV1F23xx8AB1/?p=3#reply', true],
      ['https://video.example.test/video/av13072?p=6', true],
      ['https://video.example.test/video/av999/', true],
      ['https://video.example.test/', false],
      ['https://video.example.test/bangumi/play/ss23', false],
      ['https://search.example.test/video/BV1kX4y1d7RT', false],
      ['https://video.example.test/video/help', false],
      ['https://video.example.test/video/av13072/settings', false],
    ],
  },
]
