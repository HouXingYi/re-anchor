# Re:Anchor 技术设计

Re:Anchor 由独立桌面客户端和集中式服务端组成。桌面工作台提供「浏览与采集」和「访问策略」。本文描述当前 V8 数据模型及运行边界。配套资料见 [PRD](prd.md)、[匹配引擎详细设计](technical-design/matcher.md)、[接口契约](../contracts/README.md)和[开发与部署](development-and-deployment.md)。

## 1. 设计决策

用户在内置浏览器打开网页及所需状态，用点选、AI 对话或两者结合确定本轮的一个屏蔽目标。业务持久化的最小单位是可独立修改的目标，其下保留当前指纹和一次确认的静态现场。

| 问题 | 实现与代价 |
| --- | --- |
| 如何确定此页适用的规则 | 主进程在文档、完整网址或配置变化时筛选。页面 DOM 变化沿用本地订阅 |
| 如何配置嵌套目标 | 可先停用策略，再依次采集并统一启用。生效的父级保护其覆盖范围 |
| 如何处理悬浮面板或异步内容 | 展开后点选，保存面板结构与触发关联。运行时面板再次出现时由 SDK 重新匹配 |
| 如何处理页面结构变化 | 从目标详情重新采集本条规则，核对高亮后用新指纹和快照更新。两种页面结构都需保留时，可以追加独立目标 |
| 如何核对过去的现场 | 静态 DOM 保留结构与选中节点标识，截图保留实际外观。目标详情提供两种视图 |

## 2. 部署与信任边界

```mermaid
flowchart LR
    UI["React 工作台"] <-->|"受限 preload IPC"| E["Electron 主进程"]
    E --> W["浏览 WebContentsView"]
    E <-->|"扩展中继页"| SW["MV3 worker"]
    SW <-->|"文档路由"| C["各 Frame 的内容脚本"]
    W --- C
    C --- M["本地匹配 SDK"]
    E -->|"回环 HTTP 或远程 HTTPS"| J["Spring Boot"]
    J --> DB[("MySQL 8.4")]
    J -->|"采集对话"| PY["Python Agent"]
    PY --> K["Kimi"]
```

| 工程 | 入口 | 核心职责 |
| --- | --- | --- |
| Web | [Studio.tsx](../re-anchor-web/src/studio/Studio.tsx) | React + Ant Design 工作台，维护浏览、采集和访问策略的界面状态 |
| 客户端 | [studio.ts](../re-anchor-desktop/src/studio.ts)、[window-pages.ts](../re-anchor-desktop/src/window-pages.ts) | 原生浏览视图、IPC 校验、地址栏、会话和本地网页分区 |
| 内置扩展 | [worker.ts](../re-anchor-extension/src/worker.ts)、[content.ts](../re-anchor-extension/src/content.ts) | 文档接入、点选、候选、快照与屏蔽仲裁 |
| 匹配 SDK | [index.ts](../re-anchor-matcher/src/index.ts) | 本地指纹编译、查询、订阅和匹配证据 |
| Java | [policy 包](../re-anchor-server/src/main/java/io/reanchor/server/policy) | 账号资源隔离、聚合查询、原子写入、幂等、迁移与分析转发 |
| Python | [main.py](../re-anchor-agent/app/main.py)、[provider.py](../re-anchor-agent/app/provider.py) | 校验多模态输入、调用模型、验证配置建议 |

业务网页使用启用 sandbox、隔离上下文且禁用 Node 集成的 WebContentsView。只有工作台的本地主文档可以调用工具 IPC。桌面启动一个仅监听 `127.0.0.1` 随机端口的 `/handshake` 页面，让内容脚本报告 Chromium 标签身份。之后扩展经固定中继页与主进程通信，消息携带 tab、frame、documentEpoch 与请求 ID，页面导航后原文档的回复会失效。宿主接受无内嵌凭据的 HTTP(S) 网址，保留用户激活的普通新前台标签链接。

切至访问策略时原生浏览视图暂时脱离工作台，保留网页状态和已加载的策略。快照在 Web 工作台的沙箱 iframe 中查看。Windows 托盘可以隐藏、唤醒或退出桌面客户端。发布包内置 React 产物与扩展，开发夹具和测试入口只随源码工具使用。

## 3. 账号、工作区和策略

```mermaid
erDiagram
    app_user ||--o{ login_session : opens
    app_user ||--o{ environment : owns
    app_user ||--o| environment : defaults_to
    app_user ||--o{ bookmark : owns
    app_user ||--o{ command_receipt : scopes
    environment ||--o{ access_policy : owns
    access_policy ||--o{ url_rule : groups
    url_rule ||--o{ protected_target : applies
    protected_target ||--|| target_snapshot : holds
```

| 记录 | 关键字段和约束 |
| --- | --- |
| `environment` | 保留原有工作区 ID。账号可通过 `workspace_id` 指定默认工作区 |
| `access_policy` | 工作区、名称和启用状态。创建时停用 |
| `url_rule` | 所属策略、名称和正则。Java 校验语法，工作台与主进程使用 JS RegExp 执行 |
| `protected_target` | 所属规则、独立开关、名称、屏蔽方式、采集网址、指纹和修订号 |
| `target_snapshot` | 当前 DOM、已确认节点标识与截图。列表只加载目标摘要 |
| `bookmark` | 当前账号的收藏，同一账号内同一网址只保留一条 |
| `command_receipt` | 按账号、操作和幂等键去重。账号行锁覆盖短事务，推理与浏览操作在事务外完成 |

V6 增加账号和会话，将原工作区和数据归入「本地用户」。V7 增加按账号保存的收藏。V8 增加默认工作区引用，保留已有工作区、策略和旧版数据。旧健康统计、待办、样本与报告表保留在数据库及备份中，当前客户端和业务接口停止读写这些功能。V1 到 V5 的历史迁移保持原样。 [Flyway V8](../re-anchor-server/src/main/resources/db/migration/V8__primary_workspace.sql)

`GET /api/v1/workspace` 首次为账号选择并固定默认工作区，优先沿用已有策略的工作区，在符合条件的多个工作区中按 ID 选定。没有旧工作区才创建新的。`resumeEnvId` 可以恢复当前账号的原工作区，默认引用不会随其改变。开发模式显式重启时使用该参数恢复先前页面，正式版从默认工作区的起始页进入。浏览器存储按服务、账号和工作区 ID 隔离，策略与网页登录态各自沿用原分区。 [工作区解析](../re-anchor-server/src/main/java/io/reanchor/server/environment/Workspaces.java) · [开发模式恢复](../re-anchor-desktop/src/development.ts)

服务端规范化昵称后用唯一键处理首次注册。登录生成有效期 30 天的会话，数据库只保存令牌摘要。桌面使用系统加密存储保留会话，启动时校验。昵称用于识别账号，知道昵称即可登录。退出或会话失效会销毁原生视图，断开工作台和扩展，再回到登录页。 [会话边界](../re-anchor-server/src/main/java/io/reanchor/server/infra/Sessions.java)

## 4. 本轮采集与结果确认

```mermaid
flowchart LR
    Pick[点选或切换层级] --> Local[本地候选]
    Msg[发送采集对话] --> Index[当前网页索引与截图]
    Index --> Agent[结构化建议]
    Agent --> Local
    Local --> Verify[匹配与高亮复核]
    Verify --> Confirm[确认当前目标]
    Confirm --> List[加入采集清单]
    Confirm --> Save[直接保存]
    List -->|勾选保存| Save
```

当前目标由点选和 AI 对话共同编辑。范围已唯一且本地验证通过时可以直接确认。用户可以切换层级、补充意图、重选或调整屏蔽方式。一轮只确认一个目标，匹配同类元素时仍可用一条规则覆盖一个已验证的集合。「加入清单」暂存目标并进入下一轮。清单在右侧面板单独显示，支持选中部分目标或全选后保存。「直接保存」提交当前目标。

点选的悬停与点击使用同一套元素解析。优先完整控件，位置与尺寸相同且没有扩大交互面的父级可以合并，其他层级供手动调整。对悬浮面板，在本轮采集中保留打开时的候选与面板快照，关闭后仍能继续处理草稿。文档、触发关联或已选证据变化时需要重新核对。 [点选与悬浮证据](../re-anchor-extension/src/picker.ts)

AI 分析由 `capture.assist` 发起。扩展按区域、控件和同行结构生成索引，传入当前视口、URL、草稿与有限对话。每次至多 300 个候选和 12 条历史消息。区域临时编号与本轮文档的节点关联，桌面端复核回复中的编号、所属区域和网页身份。模型只能提出结构化建议。符合同一目标范围且通过本地核对的结果才进入草稿。

遇到合理的多个范围时，工作台可以显示澄清或可预览的选项。简单选择通过 `capture.choose` 复核本轮节点。继续描述或请求纠错时重新采集证据，携带有限的自然语言上下文，旧编号不会进入新一轮请求。部分模型故障可以利用本地索引提示选项，须由用户明确选择。只有通过核对的变更才进入草稿撤销历史，取消或离开页面时忽略过期响应。 [桌面配置](../re-anchor-desktop/src/configure.ts) · [建议预检](../re-anchor-web/src/capture/advice.ts)

单项和集合复用匹配 SDK。集合预览核对实际节点身份，数量相同也可能是选错对象。用户可查看高亮和临时屏蔽效果。保存会重新检查完整网址、文档、修订号、命中集合及快照标识。已确认目标移到采集清单后仍需要在提交时复核。证据过期会要求重新预览。 [提交验证](../re-anchor-web/src/capture/verification.ts)

`POST /api/v1/captures` 一次提交工作区、策略、网址规则及最多 32 个目标。请求携带相关规则的 `expectedPattern` 和重采目标的 `revision`。`scope=current` 只应用本次保存的目标，`scope=all` 才统一修改共享的生效网址。新建或更新策略、规则、目标与快照在同一事务内完成。重新采集在核对旧修订号后替换当前指纹和快照。成功后刷新当前浏览器策略。 [批量保存](../re-anchor-server/src/main/java/io/reanchor/server/policy/CaptureBatch.java)

## 5. 即时匹配与快照

完整网址包含协议、域名、端口、路径、查询和片段。多条已启用规则符合网址时合并其启用目标。匹配器在页面内订阅 DOM 变化，异步页面、重渲染与再次出现的浮层可以重新匹配。扩展上报当前命中 ID 供界面展示，该状态不累计成在线健康度。

同一节点存在多种限制时按遮罩、模糊、透明的次序决定效果。生效父级覆盖子目标，取消父级后重新仲裁。事件捕获阶段阻断相应页面交互。匹配与屏蔽由客户端完成。 [引擎与扩展设计](technical-design/matcher.md)

[快照视图](../re-anchor-web/src/shared/FrozenView.tsx)提取已保存节点标识，在 `sandbox` iframe 中标记当时的命中范围。HTML 先在惰性模板中清洗，内容安全策略阻断外部资源与表单提交。截图可用于核对实际外观，冻结页面用于查看当时的 DOM 结构。

## 6. 模型请求与诊断

[分析契约](../contracts/agent/openapi.json)提供健康检查和 `configure`。Java 按配置转发请求，Python 读取模型密钥。默认使用本地证据和结构化返回校验限制建议范围。页面索引和视口截图可能包含可见业务数据。点选、预览和现有策略的实时执行均可本地完成。

模型连接阶段最多等待 6 秒。明确未发出请求且发生临时连接错误时可重连一次。证书、域名解析、读写超时和 HTTP 错误不会触发重连。Agent 的外部推理受 82 秒预算限制，Java 转发等待上限为 90 秒，单个 JSON 请求最多 16 MiB。模型请求失败时保持原草稿，用户可继续点选。 [Agent 传输](../re-anchor-agent/app/transport.py) · [Java 转发](../re-anchor-server/src/main/java/io/reanchor/server/ai/AgentClient.java)

Agent 以可选 `X-RA-Trace` 回执提供尝试状态、HTTP 状态和错误分类。Java 校验后透传，桌面端用来解释或回退当前请求。持续的 AI 历史记录已移除。`RA_AI_DIAGNOSTICS=1` 可向进程输出本轮请求编号、阶段和结果等诊断字段，对话、网页证据和模型原文不进入诊断输出。 [诊断代码](../re-anchor-desktop/src/analysis-diagnostics.ts)

## 7. 开发验证与排错

`pnpm fixtures` 独立启动合成站点。`pnpm check:local` 使用隔离数据库、模拟 Agent 结果和桌面工作台跑端到端验证。静态样本通过实际 DOM 节点标识比较漏选、误选和重复命中。模型关闭、页面换序、嵌套 Frame、已屏蔽父级和悬浮菜单等场景由开发用测试覆盖。 [测试入口](../re-anchor-testing/README.md)

| 症状 | 先检查 |
| --- | --- |
| 策略已启用却未屏蔽 | 当前工作区、目标开关、完整 URL 正则、目标所在 Frame 以及是否存在候选歧义 |
| 点选范围太小或不能确认 | 当前选择层级、同类候选是否重叠、面板是否已展开、高亮与目标是否一致 |
| 加入清单后不能保存 | 是否跨文档、目标是否变化、原网址规则或修订号是否过期 |
| 冻结页面与实际页面不同 | 现场是否为局部根、DOM 是否截断，或真实页面是否依赖脚本与外部资源 |
| AI 不可用 | Agent 的 `/health` 与模式、密钥配置、请求大小及模型响应分类 |

开发重启、远程部署和打包见[开发与部署](development-and-deployment.md)。
