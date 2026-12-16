# 桌面宿主

根目录执行 `pnpm dev` 持续开发，或通过 `pnpm local` 启动已有构建。`pnpm start` 只启动已构建的 Electron，需要另行启动业务服务。

- [main.ts](src/main.ts) 启动内置示例站点与单实例工作台，Windows 托盘负责隐藏、唤醒和退出。
- [studio.ts](src/studio.ts) 仅接受工作台主文档经 preload 发送的 IPC。[account.ts](src/account.ts) 管理当前服务、昵称会话及账号隔离。可通过 `RA_API_URL` 或便携版旁的 `server.json` 配置集中式服务。网页拿不到工作台 API。
- [window-pages.ts](src/window-pages.ts) 管理浏览、手动修复、实验室视图与环境分区。切换工作区保留浏览位置。修复使用相同环境的独立页面，离开修复工作区时释放。
- [policies.ts](src/policies.ts) 为启用规则编译正则。[browser.ts](src/browser.ts) 在顶层 URL、文档代次或策略变化后重新筛选。命中统计异步提交。
- [configure.ts](src/configure.ts) 在用户发送时采集页面索引和视口，核对模型使用的节点编号，拒绝跨页面的过期结果。
- [blind.ts](src/blind.ts) 在隔离的模拟页面上检查归档回答，单独调用当前模型时仅发送该场景。
- [lab.ts](src/lab.ts) 只加载内置站点的测试路径，使用单独的内存分区。根据节点身份比较实际与预期。模型测试不写回业务目标。

测试命令见[主说明](../README.md)。`pnpm package:win` 生成未签名便携开发版。构建后使用 `node deploy/local.mjs --check-package` 检验可执行文件资源、托盘唤醒、二次启动和关闭。Playwright 只用于测试。
