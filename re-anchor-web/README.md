# Re:Anchor 工作台

这是 Electron 的 React 渲染进程，使用 TypeScript、Vite 和 Ant Design。浏览器网页由宿主的 `WebContentsView` 承载。工作台向宿主上报可用区域与可见性，打开对话框前先隐藏原生视图。

## 开发与验证

在仓库根目录安装工作区依赖后运行以下命令。

```powershell
pnpm --filter @re-anchor/web dev
pnpm --filter @re-anchor/web typecheck
pnpm --filter @re-anchor/web test
pnpm --filter @re-anchor/web build
```

开发地址是 [http://127.0.0.1:5173/](http://127.0.0.1:5173/)。普通浏览器启动开发版时，右上角显示「本地演示」。环境、任务与结果放在内存中，刷新后重置。可以录制收起和展开包裹，点选商品的「编辑」，选择「整组，含新增」并确认高亮，然后保存指纹、授权复验或保存现场。演示用例中故意包含一条同数错配。

生产构建输出到 `dist/`，由桌面宿主加载 `dist/index.html`。生产版缺少 `window.reAnchor` 时会提示从桌面端启动。演示页和内存桥仅在开发构建中引入。正式联调使用桌面端、扩展、匹配 SDK、本机业务服务及配置的 AI 模式。独立演示中的回放、定时配置、模型与静态样本为界面示例，不能作为实际匹配或性能数据。

## 交互和数据

- `src/Studio.tsx` 管理三个工作区、环境、浏览器占位与工作区互斥。`src/bridge.ts` 负责 IPC 调用、事件订阅和异步 AI 任务。Java 路径按 [服务契约](../contracts/server/openapi.json) 去掉 `/api/v1` 前缀后交由宿主转发。
- `src/Capture.tsx` 处理事件录制、意图澄清、候选预览、屏蔽体验、版本发布与现场保存。候选使用本地引用，模型可以排序和解释，不直接提供可执行选择器。手改 CSS 后重新预览。原始 CSS 对照不能发布，正式发布前再核对文档、上下文和对象。
- `src/Authorization.tsx`、`src/Replay.tsx`、`src/RepairEditor.tsx` 处理风险复核、单次与定时授权、回放进度、历史版本及修复验证。宿主领取和执行任务。验证修复须重新授权，验证通过后仍需人工确认发布。
- `src/CaseLab.tsx` 分开运行内置交互和用户现场。现场以 V1 指纹核对用户选定版本，批量运行使用每个用例的最新现场。快照只涵盖本地静态结构，缺失或不可用的样本列为未执行。对象逐一比对，重复命中计为额外对象。报告分别显示集合完全一致数和断言通过数。
- `src/model.test.ts` 覆盖候选排序、去重、发布失效条件、报告与输入边界。`src/bridge.test.ts` 覆盖视图隐藏、订阅释放、AI 多轮与取消协议。桌面原生视图、真实扩展和后端联调由桌面项目的集成检查覆盖。
