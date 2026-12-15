# 履约示例与实验室

`pnpm build` 后由桌面自动启动示例站点。独立使用可在[无点选专项](src/blind)保存 12 个合成场景和原 Kimi 实验的结构化回答。测试时重新构建索引、拆分操作、生成指纹，再用 SDK 逐个核对元素。视频网址另测 10 个字符串。重新询问模型只使用当前指令、模拟网址、索引和未标记视口。静态现场点击标记仅更改独立样本的预期，不写入业务规则。

根目录执行 `pnpm fixtures`。全部订单与商品均为虚构。

| 地址 | 用途 |
| --- | --- |
| / | 手动进入订单页，切换模拟版本。操作只影响合成站点 |
| /?case=baseline&ready=1 | 直接打开商品列表，可替换 case 参数查看换序、条件、重复或结构改版 |
| /frame、/site-frame | 双层不同端口、不同主机与 Open Shadow 根 |
| /navigation | 具名链接、普通新标签页和弹窗处理 |
| /blind?id=v3 | 无点选专项的普通视频页。模拟页面不含标准答案 |
| /empty | 冻结文档容器，仅加载测试执行器 |

`scenarios.ts` 维护独立的对象预期与基准指纹。真实快照保留预期的 data-ra-id，实际结果由 SDK 解析的 DOM 节点提取。比较时同一对象的重复命中也会计入误选。快照不执行原站脚本，不能模拟外部服务及跨根导航。

根目录执行 `pnpm --filter @re-anchor/testing exec playwright install chromium` 和 `pnpm --filter @re-anchor/testing test`。便携版和完整集成验证见[主说明](../README.md)。
