# Electron 宿主

从仓库根目录执行 `pnpm build`。已有后端时用 `pnpm start`。本地自包含入口和端口见[启动说明](../README.md)。

- `src/studio.ts` 只为本地工作台主文档开放 IPC。窗口与业务 WebContentsView 各自隔离，网页无法调用 Java 代理。
- `src/window-pages.ts` 管理原生视图的尺寸、可见性和环境切换。进入回放区会摘下运营视图，结束后再切走时释放回放标签。
- `src/profile.ts` 为不同环境使用持久分区。隐藏中继加载本地扩展页面，用独立握手地址绑定 tab，回包校验 tab、frame 和 documentEpoch。
- `src/browser.ts` 管理页面导航和多帧采集同步。内置视图仅可导航 HTTP(S)，拒绝弹窗和权限请求。
- `src/replay.ts` 管理回放授权、工作区代次和运行状态。
- `src/execute-path.ts` 处理步骤登记、动作回执与后置核验。动作执行最多一次。前置步骤失败时保留原因，最终目标不触发点击。回放进度仅发给工作台。
- `src/lab.ts` 隔离加载合成站点和惰性快照，分别运行原始 CSS 和完整匹配。实际对象按业务键多重集核对。

`pnpm smoke` 只打开临时分区和合成页面。`.\deploy\start.ps1 -Check` 会自动创建专用服务并运行 `integration.ts` 和 `workbench-test.ts`。诊断输入仅在源码测试模式下启用。便携版不复制这三个测试入口、Playwright 或开发演示页。
