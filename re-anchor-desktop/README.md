# 桌面宿主

根目录执行 `pnpm dev` 持续开发，或通过 `pnpm local` 启动已有构建。`pnpm start` 只启动已构建的 Electron，需要另行启动业务服务。

- [main.ts](src/main.ts) 启动单实例工作台。最小回环服务 [handshake.ts](src/browser/handshake.ts) 只提供带 nonce 的 `/handshake`，用来绑定扩展报告的 Chromium 标签身份。Windows 托盘 [tray.ts](src/system/tray.ts) 负责隐藏、唤醒和退出。
- [studio.ts](src/app/studio.ts) 仅接受工作台主文档经 [preload.ts](src/preload/preload.ts) 发送的 IPC。「浏览与采集」通过 [window-pages.ts](src/browser/window-pages.ts) 挂载原生浏览视图，「访问策略」可在 Web 沙箱 iframe 查看冻结快照。切换时保留浏览位置。 [快照视图](../re-anchor-web/src/shared/FrozenView.tsx)
- [account.ts](src/app/account.ts) 管理集中服务地址、昵称会话和账号隔离。客户端通过 `GET /workspace` 取得隐式工作区，浏览器分区（[profile.ts](src/browser/profile.ts)）按服务、账号与工作区 ID 隔离。可通过 `RA_API_URL` 或便携版旁的 `server.json` 配置集中式服务。
- [policies.ts](src/app/policies.ts) 为启用规则编译正则。[browser.ts](src/browser/browser.ts) 在顶层 URL、文档代次或策略变化后重新筛选。扩展本地处理 DOM 更新、命中检测和屏蔽。
- [configure.ts](src/ai/configure.ts) 在用户发送时采集当前网页索引与视口，并核对建议中的节点和文档编号。`RA_AI_DIAGNOSTICS=1` 可在进程输出查看当次请求阶段和错误分类。 [分析诊断](src/ai/analysis-diagnostics.ts)

[test-fixtures.ts](src/testing/test-fixtures.ts) 和 [test-blind.ts](src/testing/test-blind.ts) 提供离线夹具和回归辅助模块。仓库根目录执行 `pnpm fixtures` 或 `pnpm check:local`，详见[开发测试](../re-anchor-testing/README.md)。

`pnpm package:win` 生成未签名的 Windows 便携开发版，内置 React 产物和扩展。打包排除 `testing/` 测试模块、合成站点和 Playwright。构建后使用 `node deploy/local.mjs --check-package` 检验可执行文件资源、托盘唤醒、二次启动和关闭。
