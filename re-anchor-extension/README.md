# Re:Anchor 内置扩展

本包是 Electron 随应用加载的 Manifest V3 扩展。业务网页不包含 Electron 桥，也不能从页面脚本直接发起采集、分析或保存。根目录运行 `pnpm --filter @re-anchor/extension build`，产物在 `dist/`。使用 `pnpm --filter @re-anchor/extension test` 运行本地 Chromium 扩展测试。

## 阅读顺序

1. `src/relay/relay.ts` 通过受信任的中继页与桌面端通信。`src/background/worker.ts` 仅接受扩展自己的端口，每个文档由标签、Frame 与文档代次共同标识。失效文档不能消费新命令。
2. `src/content/channel.ts` 和 `src/background/routes.ts` 识别父子 Frame，通过完整的根链定位目标文档，解析文档内的 Open Shadow 根。跨源文档各自运行内容脚本。缺失、歧义和错误来源不作猜测。
3. `src/picker/picker.ts` 只在用户点选时拦截操作并提取候选。普通浏览没有操作路径记录。业务行键、重复行、链接路径、标题证据分别见 `src/locator/locator.ts`、`src/discovery/links.ts`、`src/discovery/regions.ts` 和 `src/discovery/headings.ts`。
4. `src/content/guards.ts` 持续订阅本地 SDK，`src/content/overlay.ts` 使用独立的闭合组件绘制遮罩或毛玻璃。透明模式保留原画面。三种模式均在捕获阶段限制操作，父级生效时抑制其后代，同一节点按遮罩、模糊、透明的顺序取最强效果。停用父级后仍然有效的子策略立即接管。
5. `src/picker/popup.ts` 关联已展开的悬浮面板与触发控件。`src/picker/popup-evidence.ts` 在展开时验证并保留快照，收起后仍可确认。页面地址、触发控件或关联关系改变时需要重新采集。
6. `src/discovery/card-groups.ts` 和 `src/locator/scoped-position.ts` 在所属区域内识别卡片和位置，预览与长期屏蔽使用同一份指纹。

## 点选和匹配范围

- 点到图片或按钮时，层级中会保留实际可见的子元素和可选的外层。只有位置及尺寸一致且没有其他有效内容时，默认选择才会向包装层提升。可直接点有明确边界的容器留白。
- 对大图旁已验证的矩形卡片组，点封面或标题默认选单个卡位。「选择层级」可切换到这一行、这一列或整块。也可以直接点组内的卡片间隙。存在敏感控件或已屏蔽内容时，不提供覆盖它们的组合。
- 对话解析可把同一网格内的多项编号合为一条规则。连续矩形使用一个遮罩，非连续选择逐项绘制。每行的同一操作使用 `onePerUnit`。明确指定前 N 项时，必须逐一核对编号对应的实际节点。卡片按画面从上到下、从左到右排列，普通列表和表格按区域内的 DOM 顺序计算。

## 消息契约

见 [扩展消息](src/protocol/wire.ts) 及 [工作台协议](../contracts/policy.d.ts)。

| 方法 | 行为 |
| --- | --- |
| `capture.pick`、`capture.cancel`、`capture.stop` | 开始点选、取消或结束本次点选。点击已屏蔽的父区域或其后代不会触发采集。按 Esc 可退出。 |
| `capture.discover`、`capture.resolve` | 发现页面中的可选元素，按给出的编号分组，生成指纹并逐个核实匹配对象。 |
| `capture.hint`、`capture.layer`、`capture.attested` | 提示元素位置、切换选中层级或读取悬浮面板展开时已核验的结果。 |
| `capture.snapshot` | 按当前指纹读取静态 HTML、目标定位键、视口相对位置。跨 Frame 时由中继累加位置。视口图与局部截图由 Electron 获取。 |
| `matcher.preview`、`matcher.previewGroup`、`matcher.clear` | 核对当前命中对象，返回候选分数、冲突原因及节点证据。页面目标变化发送 `matcher.stale`。清除临时预览和试用屏蔽不会撤销长期策略。 |
| `matcher.block` | 临时预览指定遮罩效果，支持关闭。 |
| `policy.apply` | 接受宿主已按顶层完整 URL 筛选的目标集合。仅更新变化的订阅，子文档重建后自动重新路由。 |

`policy.status` 合并同一标签下各文档实际生效的长期目标 ID，临时预览不计入其中。即使首次没有命中，扩展也会继续监听文档。目标延迟加载、面板开合或卡片重排时，扩展会根据最新匹配结果调整屏蔽，并在生效目标变化时通知宿主。

`capture.discover` 可分别接收当前草稿的 `id` 和用户新点选的 `referenceId`，并在各自文档重新核对，返回 `selection` 和 `reference`。只有本轮真实候选才会给出编号。传入 `capture.resolve` 的参照若已失效，扩展返回 `STALE_REFERENCE`，宿主可提示重新点选。

## 静态快照与边界

`src/content/evidence.ts` 只在明确请求时读取目标所在文档或最内层开放根，保留可离线查询的元素、属性、文字和少量布局样式。静态副本上的 `data-ra-id` 与 `expected` 用于验证节点身份，原网页不会被写入该属性。快照不复制脚本、事件处理器、表单值、样式资源及嵌入文档。保留可用于定位的公开链接路径。上限约 3 MB、24,000 个元素、96 层，触及预算时返回 `truncated`。历史页面外观以截图为准。

网页内屏蔽只限制当前内置浏览器中的用户交互。它不能替代服务器端权限校验，也不保证阻止网页自己的脚本、网络请求、封闭 Shadow DOM 或无扩展权限文档。DOM 快照的字段过滤不会自动处理截图，使用外部模型时应留意截图中可能包含的业务信息。
