# 开发夹具与匹配验证

首次在仓库根目录执行 `pnpm build`，然后用 `pnpm fixtures` 独立启动示例站点。订单、商品和视频场景均为虚构。站点、固定样本和 Playwright 属于开发校验工具，桌面发布包只内置工作台及浏览扩展。

| 地址 | 用途 |
| --- | --- |
| / | 手动进入订单页，切换模拟版本。操作只影响合成站点 |
| /?case=baseline&ready=1 | 直接打开商品列表，可替换 case 参数查看换序、条件、重复或结构改版 |
| /frame、/site-frame | 双层不同端口、不同主机与 Open Shadow 根 |
| /navigation | 具名链接、普通新标签页和弹窗处理 |
| /blind?id=v3 | 无点选专项的普通视频页。模拟页面不含标准答案 |
| /empty | 冻结文档容器，仅加载测试执行器 |

[scenarios.ts](src/server/scenarios.ts)维护独立的预期对象和基准指纹。静态快照保存预期 `data-ra-id`，实际结果由 SDK 解析的 DOM 节点提取。同一对象重复命中也会计入误选。异步页面和跨根导航由真实浏览器夹具覆盖。

[无点选专项](src/blind)保存合成场景与历史结构化回答。测试重新构建页面索引、解析回答、生成指纹，再用 SDK 逐个核对元素。此路径通过桌面测试辅助模块运行，可离线复核结果。 [test-blind.ts](../re-anchor-desktop/src/test-blind.ts)

在仓库根目录执行 `pnpm --filter @re-anchor/testing exec playwright install chromium` 安装测试浏览器。`pnpm --filter @re-anchor/testing test` 运行夹具测试。`pnpm check:local` 验证包括桌面浏览、采集、策略及模拟模型在内的完整流程。 [验证和部署](../docs/development-and-deployment.md)
