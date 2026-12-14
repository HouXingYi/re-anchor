# Re:Anchor 内置页面助手

供桌面端加载的 Manifest V3 扩展。以 `@re-anchor/matcher` 为唯一匹配引擎，构建时打包到内容脚本。扩展没有模型密钥、业务服务地址或发送页面内容的网络请求。

## 按业务链路阅读

- 宿主与页面通过 `relay.ts`、`worker.ts` 和 `channel.ts` 通信。`routes.ts` 解析文档路径，回包类型与 Electron 共享 [relay.d.ts](../contracts/relay.d.ts)。
- `content.ts` 分发命令，`recorder.ts` 录制动作，`locator.ts`、`anchors.ts` 与 `strategies.ts` 负责提取指纹和候选。
- `proposal.ts` 生成本地修复提案，`overlay.ts` 绘制高亮，`actions.ts` 与 `assertions.ts` 处理已授权步骤和验证。

## 构建与验证

在仓库根目录执行。Playwright 浏览器已经安装时可以省略第一行。

```sh
pnpm --filter @re-anchor/extension exec playwright install chromium
pnpm --filter @re-anchor/matcher build
pnpm --filter @re-anchor/extension typecheck
pnpm --filter @re-anchor/extension build
pnpm --filter @re-anchor/extension test
```

构建输出 `dist/manifest.json`、`worker.js`、`content.js`、`relay.html` 和 `relay.js`。每个 Electron 环境需在自己的持久化会话中加载该目录，并在同一会话创建隐藏的扩展中继页。受信任的中继 preload 提供 `window.reAnchorRelay.listen(fn)` 和 `window.reAnchorRelay.report(message)`。普通业务页不需要 preload。宿主应检查中继来源、视图绑定、工作区与回放授权。

## 消息与文档生命周期

1. HTTP(S) 文档在 `document_start` 启动内容脚本。服务工作线程根据连接的实际 sender 识别标签页、Frame 和来源。文档代次使用新生成的随机标识。
2. 中继上报 `ready`、`hello`、`gone`、`event`、`result`。宿主通过当前的 `tab + frame + documentEpoch` 和唯一的 `requestId` 发送命令。重建文档后旧路由和动作令牌失效。
3. 采集状态由宿主在本标签页的 Frame 间同步。匹配和回放从顶层进入，按保存的 Frame 链进入目标文档，然后遍历该文档内的开放组件。子文档发现消息只用于关联子窗口，定位与动作命令只接受扩展端口。根不可达、来源不一致或边界不唯一时停止。
4. 表单明确要求重新登录时，预览和定位返回 `unavailable / AUTH_EXPIRED`，动作后断言返回 `{passed:false, reason:'AUTH_EXPIRED'}`。判断要求可见的单密码框和明确的登录操作，忽略隐藏、透明、只读和明确的修改密码表单。判断过程不读取可编辑输入框的值。扫码、验证码、统一登录跳转及其他语言的挑战仍需由用户核实。

具体消息类型见 [wire.ts](src/wire.ts)。

| 命令 | 行为 |
| --- | --- |
| `capture.start`、`capture.stop` | 记录用户操作。事件派发前取定位依据，在页面处理后比较可见控件和状态，兼容同步替换原节点。停止前提交待发送步骤。 |
| `capture.pick`、`capture.cancel` | 在事件捕获阶段阻止点选产生实际操作，生成 `capture.picked`。取消点选可恢复录制，点选成功由宿主结束各 Frame 的录制。 |
| `capture.snapshot` | 在已确认区域中生成受限树，过滤脚本、事件、地址、表单值和敏感控件，最多 2,000 个节点、40 层、512 KiB。截断时设置 `truncated`。静态样本不能还原交互、加载过程或跨根文档。 |
| `matcher.preview`、`matcher.clear` | 以 `fingerprint` 做严格预览。传入 `cssOnly: true` 可比较原始选择器结果。清除命令撤回预览。关联文档发生变化时发送 `matcher.stale`。 |
| `matcher.block` | 按 `enabled` 设置或解除屏蔽。观察器更新高亮，捕获阶段用当前事件路径同步复核，包括刚刚插入的控件。只阻止已确认目标，其他目标保持可操作。 |
| `matcher.propose` | 返回最多六个本地提案，仅允许调整目标 CSS 与软特征。没有充分旧证据、存在歧义或对象缺失时返回空数组。 |
| `replay.locate`、`replay.perform`、`replay.check` | 以更严格的阈值定位单个目标。令牌有效期 15 秒，仅可消费一次，执行前重查同一节点、可见性和登录状态。动作后按结构化断言读取结果。 |

## 候选生成与修复

点选时优先寻找可区分重复行的业务属性，不把行序作为对象身份。指定项保留原业务键。整组选项按当前行逐一覆盖，包含新增行。默认定位、稳定操作属性及行内角色与名称可产生不同策略。额外策略必须经过本地 SDK 复查，命中与原选择相同的对象集合。

修复提案先检查旧指纹的失败原因。只有目标缺失或证据分数不足才继续。沿用原范围、行、身份、角色、名称和排除条件，在每个预期行中独立找出唯一可信控件。遇到同名冲突、危险动作、旧名称丢失、行证据不足或超过检查预算时放弃。根据少量已核实控件生成新软特征与 CSS，再在全体行中复核节点集合。跨 Frame 返回提案时恢复完整的原作用域。候选只用于人工预览与后续验证，扩展不会发布任务或替用户执行提案。

对话服务只需接收客户端分配的临时编号、策略名称和单项或集合范围。原始节点、选择器、业务标识、登录信息和动作令牌不应作为模型参数。模型选中的编号须在本地候选池还原，外部脚本和模型提供的 CSS 不作为执行指令。

## 验证范围与局限

- `test/extension.test.mjs` 在临时 Chromium 浏览器上下文加载真实 MV3 扩展，只使用脚本提供的本地合成站点。覆盖点选副作用、动态插入首击、区域排除、静态样本、两层跨源 iframe 与双层 Open Shadow、改版提案与拒绝条件、登录门禁、动作令牌重用和重绘失效。
- `pnpm smoke` 由桌面工程运行，用于验证 Electron 原生中继和视图。需要先完成相关工程构建。SDK 的性能测量由 `pnpm --filter @re-anchor/matcher bench` 提供，统计范围见 [SDK 说明](../re-anchor-matcher/README.md)。
- 高亮使用独立的不可交互覆盖层，不修改原控件的类名、样式或禁用状态。屏蔽是页面事件拦截示例，不能约束页面内部脚本、网络行为、无权限文档或封闭组件。自绘控件、依赖可信原生输入的页面和跨新标签页操作不能保证自动复走。
- 采集时的自动遮蔽基于有限规则。现场样本可能仍含业务文本、类名和用于核对的对象键，保存前应由用户检查。明确的敏感输入不录制。无法取得具体状态变化时，录制可能只得到页面已加载的弱断言，复验前应补充明确的业务检查。
