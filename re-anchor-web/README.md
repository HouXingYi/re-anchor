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

## 从哪里开始读

从 [main.tsx](src/main.tsx) 进入 [Studio](src/studio/Studio.tsx)。根组件决定哪个工作区可操作，各页面在自己的目录内管理状态和请求。

| 目录                   | 入口和职责                                                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `studio/`              | `useEnvironments` 加载环境和任务。`useAgentMode` 在窗口获得焦点时刷新外部模型状态。`useRunEvents` 接收宿主进度并识别跨环境任务。`Viewport` 同步原生浏览器区域。                                     |
| `capture/`             | [录制状态](src/capture/recording.ts) 收集前置操作。点选成功后挂载 `FingerprintDraft`，由 `useIntent` 处理意图和候选，`usePreview` 处理高亮与失效。 |
| `replay/`              | [授权逻辑](src/replay/consent.ts) 区分手动、定时和修复验证。`useRunHistory` 加载运行与修复记录，`repair.ts` 判断哪个位置允许修复。                 |
| `cases/`               | [用例执行](src/cases/execution.ts) 选择基准和现场，`metrics.ts` 逐一比对业务标识，`history.ts` 读写批次与版本。                                    |
| `shared/` 与 `styles/` | 多个工作区共用的事件订阅、独占操作、确认弹窗、任务摘要和样式。                                                                                     |
| `demo/`                | 开发演示的内存存储、事件桥和交互样本。生产环境不引入这些文件。                                                                                     |

跨进程数据类型集中在 [contracts.ts](src/contracts.ts)。[bridge.ts](src/bridge.ts) 负责宿主调用和订阅。Java 路径按 [服务契约](../contracts/server/openapi.json) 去掉 `/api/v1` 前缀后交由宿主转发。[agentJobs.ts](src/agentJobs.ts) 管理模型任务的多轮请求、轮询与取消。

## 修改时应保持的行为

- 点击目标会冻结已录制路径。模型可以对本地候选引用排序和解释，执行的选择器仍取自本地。编辑条件使旧预览失效，原始 CSS 对照不能直接发布。正式发布与提交修复前都要重新核对文档、上下文和对象。
- 手动授权只供本次执行。定时授权仅提交计划，宿主负责领取运行。验证修复须重新授权，验证通过后仍需人工确认发布。暂停期间仍锁定工作区。
- 现场用例使用 V1 指纹匹配选定版本，批量运行使用最新版。匹配器不接收预期答案。缺失和不可用样本按未执行统计，重复命中计为额外对象。集合一致与断言通过分别展示。

各业务目录的 `*.test.ts` 覆盖状态切换、候选约束、风险与授权、修复范围以及快照判定。`src/bridge.test.ts` 验证视图隐藏、订阅释放、AI 多轮与取消协议。桌面原生视图、真实扩展和后端联调由桌面项目的集成检查覆盖。
