# 履约站点与浏览器回归

根目录执行 `pnpm build`，再执行 `pnpm fixtures` 即可独立打开站点。桌面自带站点，在桌面上使用时无需另起进程。这里所有订单和商品均为虚构。

| 路径 | 用途 |
| --- | --- |
| `/` | 从七步起点进入。版本选择保存在当前分区，仅用于模拟改版。 |
| `/?case=reorder&ready=1` | 直接查看换序后的详情。另有 baseline、growth、drift、collision、redesign、duplicate、deleted、empty、async、shadow、load。 |
| `/frame` | 使用两个不同端口的嵌套 iframe，在最内层再穿过两层 Open Shadow DOM。 |
| `/empty` | 静态结构复验容器。只允许受限标签和属性，不运行原网页脚本。 |

`src/index.ts` 提供 HTTP 服务，`src/scenarios.ts` 在宿主一侧保存预期和基准指纹。`src/fixture.ts` 分发动作，`src/state.ts` 管理订单和模拟版本，`src/view.ts` 渲染页面。实际页面不持有测试判定器。

`src/snapshot.ts` 按白名单重建静态结构，`src/runner.ts` 运行 SDK 并按命中节点提取真实业务编号。多选、漏选与重复项都会参与比较。截断样本和缺少跨根上下文的快照标记为不能复验。

首次运行 `pnpm --filter @re-anchor/testing exec playwright install chromium`。随后用 `pnpm --filter @re-anchor/testing test` 验证。跨工程命令见[根目录说明](../README.md)。
