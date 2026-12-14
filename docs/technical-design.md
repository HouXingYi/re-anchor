# Re:Anchor 单机首版技术设计

> 2026-12-14 更新。日常开发使用 Podman MySQL 和宿主机上的 Java、Python。模型接入 Kimi K3.1 Pro。启动命令与密钥位置见[本机运行说明](../README.md)，回归结果见[验收记录](implementation-status.md)。

2026-12-13 · 方案 B · [原始需求](product-requirements.md) · [PRD 与验收](prd.md) · [交互原型](prototype/index.html) · [演示路线](prototype/README.md) · [三项技术调研与对照实验](research/locator-reuse.md)

**实施进度**　首版已完成本机开发和核心链路联调。下文保留目标设计与评估门槛。工程采用七个平级目录，实际入口、已验证能力与差异见[执行计划](execution-plan.md)、[启动说明](../README.md)和[验收记录](implementation-status.md)。部署时以 [Compose 配置](../deploy/compose/compose.yaml)为准。

**阅读导航**　[架构与边界](#architecture) · [开源选型](#reuse) · [指纹协议](#contracts) · [Python AI Agent](#agent) · [独立匹配 SDK](#matcher) · [回放与自愈](#replay) · [Java 业务服务](#server) · [部署与恢复](#deploy) · [Playwright 验证](#playwright) · [实施顺序](#delivery)

<a id="architecture"></a>

## 1. 设计结论

用户点选商品行上的「编辑」，确认「每件商品都要匹配，新增商品也包含，排除收货信息」。录制器需要再次打开采集时的订单，匹配引擎需要在符合范围的其他订单里识别整组按钮，检查器需要逐行核对。采集时有三件商品，不能据此规定每次恰好命中三个按钮。

**分开保存复现路径和可发布指纹。** 路径含环境、入口和有序动作，每步引用独立的单目标指纹。接入方获得目标指纹和版本化 SDK，直接在用户正在操作的页面识别元素。两者都不依赖回放路径。月度健康检查在用户交出操作权后复现路径，使用同一个 SDK 验证目标。只有证据充分的定位异常才进入 AI 修复。

**方案 B 采用两个独立部署单元。** 桌面客户端安装在宿主机。Java、Python 和 MySQL 通过 Docker Compose 在同一台机器上启动，可以独立于客户端更新和停止。首版单机单用户，无产品账号、登录、鉴权、角色或团队系统。用户在业务网站的登录、对回放动作的明确授权仍然保留。

| 组件 | 技术选型 | 运行职责 |
| --- | --- | --- |
| 桌面工作台 | Electron 主进程、WebContentsView、React、TypeScript、Vite、Ant Design | 管理浏览器环境、互斥工作区、用户确认和动作执行许可。 |
| 网页扩展 | 随包自研 Manifest V3 扩展 | 逐 Frame 点选、采集、定位、展示与执行。独立 Chrome 扩展留到二期。 |
| 独立匹配 SDK | `@re-anchor/matcher`，TypeScript 规则核心与 DOM 适配器 | 本地查询、持续观察、L1 自适应、证据输出。可由其他浏览器应用独立集成。 |
| Java 业务服务 | Java 21、Spring Boot 模块化单体、Spring MVC、MyBatis-Plus、Flyway | 唯一业务 API 与数据库写入方，管理版本、授权、检查、运行、AI 任务和用例。 |
| Python AI Agent | FastAPI、Pydantic，优先试用 Pydantic AI Slim 接入模型，保留供应商 SDK 适配接口 | 分析最小脱敏上下文，生成澄清、候选、风险说明与修复建议。选型依据和替换条件见第 4.3 节。 |
| 持久化与部署 | [MySQL 8.4 LTS](https://dev.mysql.com/doc/refman/8.4/en/mysql-releases.html)（InnoDB）、快照文件卷、Docker Compose | 结构化记录与脱敏快照在本机持久化，业务会话留在 Electron 分区。 |
| 验证 | 独立夹具、Playwright、JUnit 5、Podman MySQL、Pytest、打包联调 | 固定同一份指纹跨端验证，以独立预期判断误选、漏选、重复动作及恢复结果。 |

以下是待实现的工程设计。PRD 规定产品行为。包名、接口、镜像约定、参数和性能预算用于指导开发。第 9 节区分原型、最小实验与正式产品验收。

<a id="reuse"></a>

### 1.1 从需求出发选择开源组件

新功能先列出必须通过的 PRD 用例和最容易误判的反例，再查项目官方文档、可用接口和开源实现。优先在真实目标运行环境做最小实验，比较正确性、时延、包体、数据离开本机的范围及维护成本。引入依赖前记录许可证与分发条件、锁定版本、失败时的替代实现及回归用例。以下“试用”表示可做适配验证，“参考”表示只借鉴设计。源代码中出现的内部接口不作为产品依赖。

| 需求与验收 | 已有实践 | 首版取舍及验证重点 |
| --- | --- | --- |
| 点选后展示可编辑 CSS，AC-02、03 | [@medv/finder](https://github.com/antonmedv/finder)、[Playwright Codegen](https://playwright.dev/docs/codegen) | 在采集端试用 finder 生成单项候选，用 Codegen 做开发对照。唯一命中还需经过换行、重绘和身份验证。 |
| 识别图标按钮及同名干扰，AC-03、04 | [dom-accessibility-api](https://github.com/eps1lon/dom-accessibility-api/blob/main/sources/index.ts) 的 `getRole` 和 `computeAccessibleName` | 试用于小范围候选的语义提取。对照可见文字、ARIA 名称和真实业务对象。单独测量大量节点重绘的成本。 |
| 连续识别、嵌套根和实际拦截，AC-04、05 | [MutationObserver](https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver/observe)、[Playwright Locator](https://playwright.dev/docs/locators) | 运行时复用浏览器原生观察器。SDK 实现规则索引、逐行覆盖、差异和拒绝歧义。Playwright 在外侧验证，避免自动重试掩盖首个事件漏拦。 |
| 录制及回放，AC-06 | [Puppeteer Replay 步骤协议](https://github.com/puppeteer/replay/blob/main/src/Schema.ts)和[执行器](https://github.com/puppeteer/replay/blob/main/src/Runner.ts) | 参考步骤、断言、执行前后钩子的拆分。其数字 Frame 路径无法稳定表达相似子页重新排序，保留逐层宿主定位、动作授权及结果未知保护。 |
| 定时检查，AC-07 | [Spring Scheduling](https://docs.spring.io/spring-framework/reference/integration/scheduling.html)、[Quartz 错过触发时间的策略](https://www.quartz-scheduler.org/documentation/quartz-2.3.0/tutorials/tutorial-lesson-06.html) | 单机使用 Spring 唤醒扫描和 MySQL 合并等待项。即便调度器选择补一次，仍需另验工作区、路径和授权。暂不增加第二套持久化调度器。 |
| 跨版本重定位，AC-08、09 | [Similo2 评分与判卷](research/locator-reuse.md#similo)、[Healenium 树比较实测](research/locator-reuse.md#healenium) | 保留局部多特征排序、已确认基准与候选复查。先判断身份与范围，分母独立于当前候选集合。相同数量仍要逐个验证。 |
| 自然语言找目标，AC-02、09、11 | [Stagehand 4.5 的观察与映射](research/locator-reuse.md#stagehand)、[Midscene 的视觉断言](https://github.com/web-infra-dev/midscene) | 用短期编号关联脱敏证据，本地还原为指纹。范围失效时停止采集。真实业务页不开截图模型和自主操作。 |
| 现场样本，AC-10、11 | [rrweb 的记录、脱敏与重建选项](https://github.com/rrweb-io/rrweb/blob/main/guide.md) | 借鉴局部裁剪和遮蔽。用户主动保存白名单数据树，避免整段录制。静态重建只验结构，业务动作在交互夹具复验。 |
| 端到端验收，AC-12 | [Playwright 扩展测试](https://playwright.dev/docs/chrome-extensions)与 [Electron 自动化](https://www.electronjs.org/docs/latest/tutorial/automated-testing) | Chromium 夹具与扩展回归优先采用 Playwright。Electron 层另做打包与视图验证，见第 9.6 节。 |

### 1.2 复用决策与生产边界

**首版不新增这三个项目的生产依赖。** [专项调研](research/locator-reuse.md)记录固定提交、许可证、源码入口、合成 DOM、实测分数和适用限制。结合[已有浏览器与 Agent 实验](experiments/reuse-probe/README.md)，确定以下分工。

| 可直接使用的范围 | Re:Anchor 采用的设计 | 对应实现位置 |
| --- | --- | --- |
| 复核 Similo2 作者发表的结果。未查到该快照的明确源码许可，不引入其代码和数据。 | 多特征排序前先验身份，保留前两名及拒绝原因，按行建立预期。 | `packages/matcher`，第 5.3 节 |
| 仅在 Java 测试侧按需调用 Healenium 的 `tree-comparing:0.4.14` 做独立对照。 | 基准、观测、修复草稿分离，候选重新查询并核实同一业务对象。 | `packages/replay`、`services/server`，第 6.5、7.2 节 |
| Stagehand 的快照和候选发现 API 可用于合成站点的可选对照，需独立浏览器环境。 | 自研扩展提取有限证据，Python 返回受约束的候选提案，客户端将提案编成指纹。 | `apps/extension`、`packages/fingerprint`、`services/agent`，第 4.6 节 |

上述对照不进入桌面安装包、默认 Compose 服务或正式测试判定器。判定器只读取事先定义的期望对象。第三方结果只作比较，不能生成测试答案、授权或已发布基准。

## 2. 模块和信任边界

```mermaid
flowchart TB
  subgraph Desktop["宿主机 · 桌面客户端"]
    UI["React 工作台"] <-->|限定 IPC| H["Electron 主进程"]
    H <-->|限定 IPC| R["环境专属扩展中继页"]
    R <-->|Port| W["MV3 Service Worker"]
    W <-->|每文档独立 Port| C["各 Frame 内容脚本"]
    C <-->|查询与差异| M["本地匹配 SDK"]
    C --> A["预览、高亮、屏蔽或经授权的动作"]
    T["隔离夹具与现场样本"] --> M
  end
  subgraph Services["同机 Docker Compose · 服务端"]
    J["Java Spring Boot 业务 API"]
    J --> DB[("MySQL 8.4 · InnoDB")]
    J --> FS[("脱敏快照卷")]
    J <-->|内部 HTTP| P["Python AI Agent"]
  end
  H <-->|回环 HTTP| J
  P <-->|最小化脱敏请求| L["外部大模型 API"]
```

| 工作流 | 调用方向 | 结束条件 |
| --- | --- | --- |
| 实时还原 | 宿主加载已确认指纹 → 内容脚本调用 SDK → 业务监听结果 | 当前文档内持续增量处理。任何一次 DOM 变化都不触发后端请求。 |
| 采集与 AI 对话 | 扩展提取特征 → Electron 脱敏 → Java 登记任务 → Python 推理 → 原路返回候选 | SDK 实测并高亮，用户确认后 Java 发布。AI 不可用时仍可手工编辑和本地验证。 |
| 健康检查与修复 | Java 合并到期项 → Electron 在回放区领取 → SDK 分步核验 → Java 记录结论 | 通过即结束。需要 L2 时进入候选生成、复验和人工确认流程。 |

| 建议工程目录 | 负责的输入与输出 | 明确边界 |
| --- | --- | --- |
| `apps/studio` | 工作区、意图草稿、候选对比、操作清单、版本和证据 | 只接收可序列化的状态，不接触业务 Cookie 或模型密钥。 |
| `apps/desktop` | 环境生命周期、视图切换、运行互斥、取消、文档路由、Java API 客户端 | 唯一持有业务 WebContents 的组件。服务端不能直接执行页面动作。 |
| `apps/extension` | 点选、事件归并、边界发现、观察、动作执行、结果高亮 | 只接受已知命令和当前文档的有效请求。业务网页无法访问服务接口桥。 |
| `contracts/` | 指纹与证据 JSON Schema、内外两套 OpenAPI、跨语言样例 | 所有端共享数据语义，接口升级先过兼容性测试。 |
| `packages/fingerprint`、`packages/matcher` | TypeScript 结构校验、候选求解、评分、覆盖与差异 | 无 Electron、网络、AI 或特定网站依赖，依赖关系止于协议和适配器。 |
| `packages/replay` | 录制路径、步骤状态、授权检查、执行后断言 | 只通过浏览器适配接口定位与动作。SDK 不提供点击接口。 |
| `services/server` | Java 模块化单体、数据库迁移、OpenAPI、服务端测试 | 管理所有业务事务。只向 Agent 提交脱敏的分析请求。 |
| `services/agent` | Python 工作流、模型适配器、工具协议、提示词和评测 | 无数据库凭据、无浏览器连接，不能发布或批准候选。 |
| `apps/fixtures`、`packages/case-runner` | 模拟页、场景脚本、预期对象、批量结果 | 只有判定器读取答案。禁止匹配器读取场景名、用例 ID 或预期清单。 |
| `deploy/compose` | 服务编排、配置模板、健康检查与备份恢复说明 | 编排范围限定为三个服务，桌面应用不随容器启动。 |

### 2.1 浏览器环境与视图

1. 主窗口展示本地工作台。在分配给网页的矩形内挂载 [WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view)，根据窗口、缩放和侧栏变化更新边界。弹窗授权和工作区切换时先隐藏业务视图，避免网页盖住工作台。关闭时显式关闭各个 WebContents，参见 [BaseWindow 资源管理](https://www.electronjs.org/docs/latest/api/base-window)。
2. 环境 ID 使用随机 UUID，名称仅供展示。每个环境使用自己的 `persist:ra-<uuid>` 分区，应用界面、测试夹具另用专属分区。环境改名不重建会话。删除时列出关联任务，先停用调度、关闭视图和端口，确认处理关联数据后才清理该环境存储。登录由用户在目标网站完成，任务不保存登录步骤或凭据。
3. 启动环境时从受控的只读目录加载解包扩展，检查版本和握手通过后才允许录制。[Electron 扩展支持范围](https://www.electronjs.org/docs/latest/api/extensions)及[加载约束](https://www.electronjs.org/docs/latest/api/extensions-api)要求使用持久会话并在每次启动时重新加载。仅测试还原静态 DOM 的环境不需要扩展。需要完整扩展的测试使用专属可清理的持久分区。
4. 业务页禁止 Node 集成，打开沙箱和上下文隔离，不暴露主进程桥。仅允许已支持的浏览网址协议。处理弹窗、权限请求、外部协议和下载时遵守明确的用户操作范围。工作台采用本地资源与严格 CSP。逐条校验 IPC 的窗口、顶层 Frame、来源和参数，不开放通用脚本执行。依据 [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security)和[上下文隔离](https://www.electronjs.org/docs/latest/tutorial/context-isolation)。
5. 运营页保持原导航状态，进入自动化时从可操作区域移除并撤销输入权。新建同一环境中的回放视图，工作台提供只读执行画面、暂停与终止控件。原页不会被回放导航覆盖。两页仍共享业务登录和服务端数据，不能用视图隔离替代操作授权。返回运营前关闭回放视图，注销全部执行句柄。

### 2.2 扩展与宿主通信

在同一业务分区中创建只加载随包 `chrome-extension://<id>/relay.html` 的隐藏中继页。仅该受信页的预加载脚本开放有限的收发方法。中继通过 [扩展消息通道](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)连接 Service Worker，内容脚本也从各文档建立 Port。中继不渲染网页输入，禁止跳转。普通业务页无此桥。

```ts
type Envelope = {
  protocol: 1
  requestId: string
  envId: string
  viewId: string
  documentEpoch: string
  frameKey: string
  runId?: string
  sequence: number
  type: "hello" | "inspect" | "observe" | "resolve" | "perform" |
        "check" | "cancel" | "result" | "fault"
  payload: unknown  // 按 type 选择独立 schema，拒绝多余可执行字段
}
```

- 通过连接所属分区、扩展身份和 Port 的实际 sender 绑定环境及 tab/frame。每次创建视图先导航至受控引导页，用一次性关联值建立 `viewId ↔ tabId`，随后清除引导值再访问站点。禁止假定 tabId 等于 WebContents ID。引导映射、导航后重连是正式版本第一项联调。
- 运行中的 Frame 用临时 ID 寻址，持久指纹不存 tabId、frameId、DOM 对象引用。每次导航分配新文档代次。回执必须同时满足环境、视图、文档代次、请求和运行一致。过期回执只记诊断，不触发动作。
- 端口断开先停发动作。重连时重新枚举 Frame、恢复观察订阅并重查页面状态。只读请求可重试。动作已经发出但没有回执时只检查后置条件，仍不能证实时结束为「执行结果未知」，不得自动重复发出点击。

<a id="contracts"></a>

## 3. 指纹、意图与录制数据

### 3.1 交付对象

每次保存形成不可变的任务修订，组合目标指纹、路径版本、验证证据和操作者确认时间。接入方导出目标指纹及算法兼容版本，不带操作路径、业务登录、用户对话或原始快照。导出前展示仍需暴露的业务标识，确需绑定指定商品时由接入方在其环境内解析相应标识。

下例对应主包裹整组编辑。`region` 和 `units` 由页面观察产生。`unitKey` 只用于区分各行，不含三个固定商品 ID。这里的属性取自示例 DOM，通用引擎没有订单或商品专用分支。

```json
{
  "schemaVersion": 1,
  "enginePolicy": "dom-v1",
  "intent": "当前主包裹内每件商品各匹配一个编辑按钮，包含新增商品，排除收货信息。",
  "scope": { "origin": "https://fulfillment.example", "pathPrefix": "/orders", "roots": [] },
  "region": { "css": "[data-package='package-1']", "cardinality": "one" },
  "units": { "css": "[data-item]", "unitKey": "data-item" },
  "target": {
    "cardinality": "onePerUnit",
    "css": [".item-edit"],
    "must": [{ "kind": "role", "equals": "button" }],
    "exclude": [{ "kind": "ancestor", "css": ".address-card" }],
    "signals": [
      { "kind": "name", "equals": "编辑", "weight": 4 },
      { "kind": "attribute", "name": "data-op", "equals": "edit-item", "weight": 3 },
      { "kind": "ancestor", "css": ".product-row", "weight": 3 }
    ]
  },
  "verify": { "ready": "regionVisible", "coverage": "eachUnit", "empty": "requireEvidence" }
}
```

- **选择范围。** 单项使用 `one` 加可验证的身份约束。集合支持 `onePerUnit` 或 `many`。仅在用户明确选择相对位置时保留“第一行”。重复数据下先核对业务键是否可区分。键缺失或重复导致身份不确定时返回待复核。禁止把采集时的位置或随机 ID 当作必需条件。
- **结构化意图。** 本地条件是有限的数据表达式，含字段比较、可见状态、祖先/邻近/区域关系、排除、逻辑组合和基数约束。文本按空白、Unicode 和语言设置归一化。商品号等身份值按原值比较。用“在售行存在状态文本”的行条件表达 CSS 不能单独表达的意图。禁止用户或模型注入可执行 JS。无证据区分在售与下架时追问，不能猜测。
- **兼容性。** 先校验 schema、操作符、正权重、上下限及 CSS 语法。高版本或未知条件拒绝执行并指出升级需求。迁移复制旧版本并重跑样例，不能静默删除未知排除条件。CSS 复制为用户正在查看的局部文本，界面同时标注适用根与完整条件。原始自然语言、追加澄清、确认意图分字段保存，只有最后一项进运行包。

示例的直接路径只有 `.item-edit`。若仅该样式移除，其余三项特征可使 L1 找回对象。若同时更换操作属性，原本的名称与结构最多只得 0.7，低于第 5 节的试验阈值。验证分级时应使用这份固定旧指纹，不能因场景名称强行判定需要 AI。

#### 单项与整组共用同一行定位方式

若意图改成「只选 CB-201」，沿用前例的 `scope`、`region`、`units` 与按钮条件，增加下列身份约束，同时将 `target.cardinality` 设为 `one`、`verify.coverage` 设为 `specifiedUnit`，`verify.empty` 设为 `reject`。示例值是可公开的虚构商品号，实际绑定值由接入方在本地解析。

```json
{
  "identity": {
    "kind": "unitKeyEquals",
    "key": "data-item",
    "expected": "CB-201"
  }
}
```

`unitKey` 说明如何识别当前行，`identity` 指定要匹配哪一行。整组模式不能带入点选行的 `identity`。单项模式不允许将业务键自动降级为行号或相似文本。仅有一个候选时同样核对身份。更换模式须重新确认意图和预览。前置定位同样适用，例如按订单号打开指定订单的「更多」。

### 3.2 路径和跨文档身份

```ts
type RootHop =
  | { kind: "frame"; host: SingleLocator; origin: string; pathHint?: string }
  | { kind: "openShadow"; host: SingleLocator }
type Step = {
  id: string; intent: string; roots: RootHop[]; locator: SingleLocator
  action: "click" | "fill" | "select" | "hover" | "scroll" | "key" | "wait"
  argsRef?: string
  before: Assertion[]; after: Assertion[]; timeoutMs: number
  risk: "read" | "possibleWrite" | "unknown"
}
type Path = { envId: string; start: StartPage; steps: Step[]; ready: Assertion[] }
```

`SingleLocator` 使用同一套区域、特征、排除和唯一性定义，定位范围始终相对于上一个根。`Assertion` 允许 URL、标题、元素出现/消失、选中值、展开状态、加载指示和显式空态。`StartPage` 保存可复现入口及必要的脱敏参数引用。参数需重输时暂停，禁止以空值代替。最终标记没有 `action`。

1. 在已获页面访问权限的文档中通过 [content_scripts 的 all_frames](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts) 分别注册内容脚本。顶层只定位 iframe 宿主。跨源内部 DOM 由子文档自身的代理处理。权限不足、注入失败、受限文档单独报告 `ROOT_UNAVAILABLE`。
2. 父层为候选 iframe 分配短期关联值，子层经扩展通道上报。父层核对消息来源窗口与对应 `contentWindow`，结合扩展实际 sender、父子关系和来源核实绑定。网页可见的值仅供关联，不作为操控授权。多同源相似 Frame 无法证实唯一性时停止。不能只按 URL 或第几个 Frame 推断。
3. 遇到开放的 Shadow Root，先确认宿主唯一，再进入该根。每一层各建观察器。宿主替换、iframe 加载、子文档重连后撤销旧节点句柄并从受影响层重新寻找。对延后挂载的根在已知宿主上做有期限的复查。支持 Frame → Shadow → Frame 等任意组合。无法进入闭合根时明确报告，禁止改选外层元素。
4. 高亮和屏蔽在目标根内执行。跨边界只发送摘要与文档短期句柄。高亮层不参与查询、采集和快照，优先使用独立覆盖层，避免写入业务类名改变选择器结果。

### 3.3 三端共享的契约及版本

`contracts/fingerprint/v1.schema.json` 是运行包的结构定义，另设 `match-evidence`、`agent-turn` 与 `path` 的版本化定义。使用 JSON Schema 2020-12 描述数据，以 [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0) 分别描述客户端 → Java 和 Java → Python 两组 HTTP 接口。示例、正反输入及预期错误码跟随契约一同提交。

| 标识 | 表达的含义 | 变化时的处理 |
| --- | --- | --- |
| `schemaVersion` | 指纹数据结构版本 | TypeScript、Java、Python 用同一套正反例校验字段类型、枚举、复杂度与未知操作符。 |
| `enginePolicy` | 归一化、特征权重解释、阈值和决策规则 | 以单独策略号标识影响命中语义的变动，保留旧策略或提示迁移并重新验证。 |
| `sdkVersion` | 客户端实际使用的引擎构建版本 | 写入预览、回放、测试证据。相同输入跨版本回归时分别报告差异。 |
| `taskId + revision` | 某个任务的已发布内容版本 | 发布时比较基线，回退仍追加修订。与 SDK 升级独立。 |
| `draftRevision + candidateHash` | 当前编辑状态及候选内容 | 意图、范围或定位器改变后重新校验，拒绝旧的模型响应和预览证据。 |

Java 校验结构、版本、上下文归属和发布前提。Python 通过 Pydantic 严格校验输入、输出及工具参数。TypeScript 还需在浏览器内验证 CSS、根链和实际命中。协议中不能出现脚本、函数、模型指定的网络地址或跨文档节点引用。自然语言意图用于解释和修复，实时识别仅执行已确认的结构化条件。

摘要按 [RFC 8785 JSON 规范化](https://www.rfc-editor.org/rfc/rfc8785) 后对 UTF-8 字节计算 SHA-256。数组保持次序，标识用字符串，拒绝重复键及非有限数。候选摘要覆盖完整可执行指纹，路径摘要覆盖环境、入口、顺序、动作、参数引用及其版本、前置指纹和断言。预览和模型输入的摘要分开计算。模型处理的匿名占位符由客户端解析为本地条件后，再生成可用于发布的候选摘要。不得将脱敏前后的摘要直接等同。

启动时 Electron 通过 `GET /api/v1/capabilities` 获取服务支持的协议、指纹及策略版本和 AI 可用性。新服务遇到旧客户端时只下发双方支持的包，保留不兼容版本供查看与迁移。客户端导入的独立指纹包也走相同校验。

<a id="agent"></a>

## 4. 采集与 Python AI Agent

### 4.1 从点选到发布

`录制 → 点选 → 意图草稿 ⇄ 澄清 → 意图确认 → 候选预览 ⇄ 修订 → 结果确认 → 发布`

- 在捕获阶段识别操作来源，通过事件路径区分图标和上层可交互按钮。普通录制只观察用户行为。点选模式先挂拦截，再显示可选轮廓，拦截目标的指针与激活事件，取消后还原。相同控件连续输入合并为一次提交值。滚动记录目的区或可复现锚点。只保留引出后续状态的悬停。去掉焦点噪声及重复合成事件。密码、验证码、支付信息等不录制。
- 给每步同时保存动作前证据和动作后变化。示例第 4 步定位「订单号对应行内的更多」并断言该行菜单出现。第 5 步断言抽屉标题对应原订单且加载结束。详情 DOM ID 不进身份规则。
- 目标点选后本地采集角色、名称、属性、附近标题、同类元素差异、路径层级及排除样本。样本不足以区分「这一个」与「全部」时优先追问。多候选应展示各自依赖和失效条件，例如绑定稳定商品号、按区块内每行匹配。用户确认的是一份明确意图。与该意图矛盾的候选不能直接发布。
- 以 `draftRevision + documentEpoch + contextRevision + intentHash + candidateHash` 绑定预览。`contextRevision` 在关联根、候选行或影响命中的特征变化时递增，覆盖 SPA 原地重绘。切候选、手改、AI 回答、导航或目标区重绘均使旧证据失效。运行实际查询并展示所有命中、漏选和排除依据。语法无效与合法零项分开。保存时复核最新证据。目标仍未出现或违反意图时只保存草稿。用户确认后服务以预期父版本号原子发布。

### 4.2 模型调用与数据最小化

| 请求 | 最小输入 | 结构化回包 |
| --- | --- | --- |
| `suggestIntent` | 选中元素的匿名引用、角色、少量附近区域和同类项差异 | 建议意图、需要追问的区别 |
| `compileIntent` | 已确认意图、局部结构摘要、允许使用的特征词典 | 候选条件、依赖、排除依据、可读解释或澄清问题 |
| `assessPath` | 动作类型、控件语义、预期影响，参数使用占位符 | 每步风险、理由、证据不足项 |
| `repair` | 失败位置、旧指纹摘要、新旧局部差异、已确认意图 | 修复单个定位器的候选差异、风险与验证建议 |

客户端在发出页面数据前按字段白名单提取，删除 URL 查询中的凭据、表单值、脚本、隐藏字段，替换客户信息、业务 ID 和自由文本中的敏感片段。同一请求中使用一致的匿名引用，映射只在本机保留。后端再次检查请求大小和字段。超出范围时返回缺失特征，先向用户说明需要的补充片段。拒绝提供仍可手动操作。现场文件、完整 DOM 和截图不随普通请求发送。密码、会话凭据、Cookie、Token 和完整订单在补充上下文时也禁止发送。

Python 封装统一模型供应商接口。模型密钥只挂载到 Agent 容器。页面文案按不可信数据处理，模型不能调用操作执行器、改授权、发布指纹或指定网络目的地。模型超时、限流、格式无效、拒绝处理时保留草稿与旧版。重试只针对未完成的分析，不能连带重放业务步骤。

### 4.3 Python AI Agent 的模块与工具边界

当前实现在 [re-anchor-agent/app](../re-anchor-agent/app/)。默认用 [Kimi K3.1 Pro](https://platform.kimi.com/docs/guide/kimi-k3-1-pro-quickstart)，通过 Pydantic AI 调用国内 Chat Completions 接口，使用严格 JSON Schema 和低推理强度。Java 提交事务后异步发起请求。Agent 为模型请求预留 25 秒，单轮上限 30 秒，Java 等待 34 秒，工作台轮询上限 36 秒。实时命中、候选生成和最终目标核验都保留在本地。

Agent 每次分析读取根目录下的 `.secrets/kimi.key`。本机默认采用 `auto` 策略，密钥缺失时报告 `off`，手工采集仍然可用。健康检查不调用收费接口。独立回归显式启用 `fixture`，只使用脱敏后的固定响应。

`services/agent` 以一个 FastAPI 服务提供四种任务。下表的 Agent 名称标识任务职责，共用同一个 Python 运行时，Java 按当前业务状态选择任务。`api` 使用 [FastAPI 与 Pydantic 请求模型](https://fastapi.tiangolo.com/tutorial/body/)并显式禁止额外字段。`workflows` 选择本轮策略，`tools` 描述允许申请的只读操作，`providers` 隔离外部模型 SDK、超时与输出格式，`prompts` 管理提示词版本，`evals` 保存脱敏输入、判定条件和回归结果。

| 工作流 | 可用证据与决策 | 终止边界 |
| --- | --- | --- |
| Intent Agent · `suggestIntent` | 比较同类按钮、区域和排除项。缺少样本时追问「只选这件，还是今后每件都选」。 | 用户确认后锁定意图。允许改写或手输，AI 不能代替用户确认。 |
| Fingerprint Agent · `compileIntent` | 对比「单项身份」与「逐行覆盖」等方案，调用只读预览，基于漏选和误选修订。 | 提供可解释的候选供逐个高亮，主动询问结果是否符合需求。无法区分时回到澄清。 |
| Safety Agent · `assessPath` | 逐步分析动作语义、可能的写入与未知影响，展示风险和判断依据。 | 用户决定一次或定时授权。没有模型结论时标明未评估和未知风险，不能默认安全。 |
| Healing Agent · `repair` | 对比失败步骤或最终目标的历史特征、当前证据和既有意图，提出局部定位器差异。 | 只提交修复草稿。改前置步骤要重新授权，完整复验且经用户接受后才生效。 |

#### 框架比较与推荐

决定框架的关键是用户看完页面后可能隔很久才答复。其间页面可能跳转，指纹可能被更新，Python 容器也可能重启。业务恢复依据是 Java 保存的任务、基线和有效证据。每轮 Python 请求只需要本轮上下文，结束后释放资源。

| 方案 | 能解决什么问题 | 本项目的取舍 |
| --- | --- | --- |
| 供应商 SDK + Pydantic | 固定请求和响应、参数校验，直接使用具体模型的特性 | 保留为基准和退路。若目标供应商与框架的结构化输出方式不兼容，替换 `providers` 即可。 |
| [Pydantic AI](https://github.com/pydantic/pydantic-ai) Slim | [类型化输出](https://ai.pydantic.dev/output/)、模型适配及 [FunctionModel 离线测试](https://ai.pydantic.dev/testing/) | **首版推荐试用。** 按任务限定输出类型，模型只能提议下一步。只安装选定供应商需要的依赖。实测见[固定回包实验](experiments/reuse-probe/README.md)。 |
| [LangGraph](https://docs.langchain.com/oss/python/langgraph/overview) | 显式图、并行任务、条件分支和中断恢复 | 当一次修复需要并行分析多个区域、分支汇合或保存推理中间结果时引入。原生 [interrupt](https://docs.langchain.com/oss/python/langgraph/interrupts) 恢复依赖检查点与线程标识，会从中断节点开头重跑。引入前先定义图状态归属，隔离收费调用及其他副作用。 |
| [Deep Agents](https://docs.langchain.com/oss/python/deepagents/overview) | 在 LangGraph 上提供任务规划、虚拟文件系统、子任务委派和长上下文管理 | 在线采集的允许动作已知，当前无需模型自主拆分路径。保留给离线分析大量脱敏失败用例、按原因分组和提出新 Case 草案的试验。仅给读样本与写草稿能力，禁止改基准和接管浏览器。 |

**实现约束。** 首版优先试用 `pydantic-ai-slim`，每轮将输出约束为带 `kind` 的结构，分支各有独立字段定义。`suggestIntent` 只允许追问或建议意图，`assessPath` 只允许风险清单或证据不足，`compileIntent` 和 `repair` 才能申请本地预览。用户补充材料、执行工具及发布版本由宿主和 Java 校验。模型结果中出现可执行脚本、动作或发布指令一律拒绝。

Java 保留脱敏摘要和工具关联信息，后续请求以新的一轮开始。若改用 [Pydantic AI 的延迟工具](https://ai.pydantic.dev/deferred-tools/)，原生续跑需传回受信消息历史和关联工具结果。采用前需复查保存期限、脱敏与供应商兼容性。当前模式不保存完整模型对话用于原生续跑。

**验证后再定版。** 固定同一供应商、模型、脱敏输入与调用预算，对比 Pydantic AI 和直接 SDK 的合法输出率、必要追问、候选实际命中、错误重试、费用与延迟。优先确认多候选、拒绝处理、超时取消及旧证据淘汰。框架与供应商都要服从第 4.5 节总重试预算，防止嵌套重试放大请求。Deep Agents 另需核对[工具调用能力](https://docs.langchain.com/oss/python/deepagents/models)、[工具裁剪](https://docs.langchain.com/oss/python/deepagents/profiles)和[人工中断持久化](https://docs.langchain.com/oss/python/deepagents/human-in-the-loop)。

### 4.4 一轮推理怎样调用本地 SDK

Agent 能请求 `previewCandidate` 和 `requestContext` 两种工具。前者对当前页面做只读匹配，后者列出缺失的特征类别和理由，由用户决定是否补充。Python 不持有浏览器句柄。Java 按任务、草稿、分析轮次和工具请求 ID 检查调用范围，Electron 核对工作区、环境、文档和当前草稿后执行。实时监听不会启动这条链路。

```mermaid
sequenceDiagram
    participant U as 用户
    participant E as Electron 与扩展
    participant M as 本地 SDK
    participant J as Java
    participant P as Python Agent
    U->>E: 点选并确认意图
    E->>J: 创建分析任务，提交脱敏上下文
    J-->>E: 202 与 jobId
    J->>P: 执行一轮 compileIntent
    P-->>J: 请求 previewCandidate
    E->>J: 查询任务进度
    J-->>E: 待验证的候选和工具请求 ID
    E->>M: 在当前文档只读查询
    M-->>E: 命中、遗漏、排除依据
    E->>J: 回传脱敏证据
    J->>P: 同一任务的下一轮推理
    P-->>J: 候选、差异和确认问题
    E->>J: 读取候选
    J-->>E: 候选列表
    E->>M: 重验用户选中的候选
    E-->>U: 高亮并询问是否符合意图
    U->>E: 确认当前结果
    E->>J: 提交当前证据和预期父版本
    J-->>E: 已发布修订
```

例如，当前区域可独立识别出三行商品。原始 CSS `button.edit` 返回五项，其中两项来自地址区和订单头。客户端只回传匿名行覆盖、两类排除原因和未解决的差异。Agent 补充区域和逐行约束后，SDK 再核对每行唯一、同名干扰已排除。即使最终显示三项，也要逐行检查，模型不能凭数量宣布成功。测试用例里的独立标准答案不进入此循环。

### 4.5 服务间协议、状态与失败处理

Java 以 `POST /internal/v1/turns` 调用 Python，每次请求完成一轮分析。请求含 `jobId`、`turn`、`operation`、`inputHash`、`contractVersion` 和该轮所需的最小上下文。回复须回显请求关联字段，并返回有判别字段的结果。下例为一次工具结果的脱敏载荷，外层请求关联字段略去。`rawCount` 是过滤前候选数，`decision` 描述应用已确认的范围与排除条件后的结果。

```json
{
  "toolCallId": "preview-02",
  "kind": "previewCandidate",
  "decision": "matched",
  "rawCount": 5,
  "unitCount": 3,
  "coveredUnits": ["u1", "u2", "u3"],
  "excluded": [{ "reason": "outsideRegion", "count": 2 }],
  "missingUnits": [],
  "conflicts": []
}
```

1. **发起。** Java 以 `QUEUED → RUNNING` 领取当前轮次，事务提交后调用 Python。Python 按需组装提示词、特征词典、已确认意图、前轮摘要和模型输出格式。模型结果须先经 Pydantic 校验，Java 再检查任务归属、允许修改的字段与基线。模型无权提供已确认标志。
2. **等待。** `clarify` 或 `requestContext` 进入 `WAITING_USER`，`previewCandidate` 进入 `WAITING_PREVIEW`。Java 持久化待办后释放请求连接与执行线程。用户答复或有效工具结果通过续接接口开启下一轮。页面已导航或草稿已变化时旧工具请求失效，需要重新提取证据。修复时没有可用的回放上下文就等待授权复验，禁止自动打开运营页。
3. **完成。** `candidates`、`riskReport`、`repairProposal` 和明确的 `noProposal` 形成终态输出，Java 记录 `COMPLETED` 及原因。任务完成仅代表分析完成。客户端仍需验算、展示差异和收集人工决定。取消或上下文失效后进入 `CANCELLED` 或 `STALE`，迟到结果丢弃。
4. **限制。** 初始预算建议每轮模型等待 30 秒，Java 调用超时略长于 Python。每次用户提交最多自动预览两轮，候选摘要重复或证据没有改善时提前结束，转人工调整。连接建立失败或明确可重试的限流可在预算内退避重试一次。结果未知的请求不盲目重发，记录 `FAILED` 和可能已产生的模型费用，保留用户重试入口。用户等待时间不占模型执行预算。
5. **审计与评测。** 保存模型标识、提示词版本、轮次、工具类型、耗时、用量、拒绝和错误分类。默认不记录原始模型报文与页面文本。离线固定回包验证状态转换，另用获准样本评测澄清是否必要、候选逐对象一致率、排除项违反次数和修复复验通过率。分别统计首次建议与用户修改后的结果。

### 4.6 从脱敏证据到可执行指纹

[Stagehand 源码](research/locator-reuse.md#stagehand)展示了“语义树中的编号 → 模型选项 → 本地路径”的做法。这里将模型输出限制为引用和条件建议，由本地编译器生成可复查的定位规则。一次观察申请和 SDK 的持续 DOM 订阅分开处理。

1. **限定采集范围。** 扩展在目标根内先定位允许区域，获取点选对象、必要祖先、同类行及明确允许的干扰样本。对每个片段分别做字段白名单和敏感值替换。指定区域定位失败、跨根绑定断开、无法执行必要的脱敏过滤时返回 `SCOPE_UNRESOLVED`，禁止回退到整页。结构不足且影响判断时只说明缺口，等待用户同意补充。
2. **建立本地索引。** 本次请求生成随机 `evidenceSetId`，仅在受信客户端保存 `ref → 根、节点句柄、角色、允许的特征及其取值`。每个编号只对本批有效。索引绑定环境、视图、目标文档代次、区域修订、草稿修订和意图摘要。Agent 只收到脱敏引用、关系、可公开的特征摘要及本轮允许的操作符。
3. **生成提案。** Python 在 `compileIntent` 或 `repair` 中返回候选范围、分组、锚点、允许使用的特征编号、排除建议及解释。与已确认意图矛盾时返回澄清。下例为一个候选片段，`p1` 是区域，`r1` 代表重复行的结构样本，`b1` 与 `b2` 是已提供的按钮样本。`x1` 是允许提供的地址区干扰样本。

```json
{
  "evidenceSetId": "set-9",
  "cardinality": "onePerUnit",
  "regionRef": "p1",
  "unitExampleRef": "r1",
  "positiveRefs": ["b1", "b2"],
  "negativeRefs": ["x1"],
  "featureRefs": ["f-role", "f-op", "f-label"],
  "explanation": "商品行内各选一个编辑按钮，排除地址区。"
}
```

4. **本地编译。** Java 校验允许的字段、编号集合和分析轮次。客户端复核本地映射、节点仍属于目标根、特征没有变化和正反例不重叠。任一编号缺失、过期或越界时整份候选返回 `STALE_EVIDENCE` 或 `INVALID_REFERENCE`，不得静默删除该项。模型不能改变硬约束、评分阈值、根、URL 或操作权限。编译器将样本关系泛化到所有行，按白名单生成 CSS 和结构化条件。用户仍可在客户端手改 CSS，重新编译并验证。
5. **验证与清理。** 正例必须命中、反例必须排除，整组再枚举当前所有行独立检查。采样两行不能把目标限定为两项。用户确认后只发布第 3 节的可移植指纹。临时编号、原始节点、敏感映射及文档代次不进入运行包。在草稿失效、根销毁、任务取消或发布后释放索引，客户端重启后重新采样。

首次建议和后续修复走同一转换器。Java 可以复用未决分析的摘要，不能复用过期节点证明。仅凭同一 URL、同一模型答复或相同命中数量均不能跳过高亮与确认。

<a id="matcher"></a>

## 5. 独立匹配 SDK

### 5.1 交付、依赖与内部模块

交付物为可独立安装的 `@re-anchor/matcher`、ES 模块、TypeScript 声明文件、支持的指纹版本清单、最小接入示例和兼容性用例。首版由扩展构建工具直接打入内容脚本，也能在没有 Electron 的浏览器工程中随应用打包。独立交付 SDK 不要求发布独立 Chrome 扩展。

```text
@re-anchor/matcher
  core/compiler       解析指纹、校验策略、生成依赖索引与不可变计划
  core/scoring        计算证据分数和置信差距
  core/resolver       必要条件、排除、消歧、唯一性与逐行覆盖
  browser/locator     CSS、文本、角色、属性、结构候选
  browser/context     祖先、相邻、区域边界和重复行上下文
  browser/adapter     Document、开放 Shadow Root、宿主提供的 Frame 代理
  browser/observer    共享观察器、合并变化、失效计算、增量差异
  diagnostics         选取依据、淘汰原因、计数和分阶段耗时
```

`core` 只处理不可变数据和候选证据，可脱离 DOM 做确定性测试。浏览器适配层读 DOM 并转换特征，宿主提供跨 Frame 路由和文档生命周期。依赖从浏览器层指向核心，核心不导入扩展 API、工作台、回放器、网络客户端或模型。SDK 不采集遥测、不写指纹、不驱动业务操作。高亮、屏蔽、点击和独立判定器均在消费方。

**对第三方能力的封装。** `@medv/finder` 仅在采集端生成候选，限制搜索根、可用属性、检查次数和耗时，位置选择器标记为依赖顺序。一次实际换序实验中 `article:nth-of-type(1) > .edit` 从 A 改为命中 C，数量始终为 1。SDK 必须核对身份，只有用户明确选择相对位置时才接受位置本身作为目标。`dom-accessibility-api` 在已缩小范围的候选上提取角色和可访问名称。因地址区和商品按钮可同名，区域与排除条件仍然是硬约束。两项能力通过适配器替换，不把第三方特有表达式写入指纹协议。

### 5.2 公开接口与接入示例

以下是接口草案。`FingerprintV1`、`Plan`、`RootAdapter` 与 `Evidence` 由包导出。`RootAdapter` 代表当前根或接入方提供的多文档代理。单文档工厂 `createDOMAdapter` 返回 `LocalRootAdapter`。只有本地适配器可以同步读取当前文档中的元素。

```ts
type Decision = "matched" | "waiting" | "empty" | "uncertain" | "mismatch" | "unavailable"
type NodeRef = { rootId: string; epoch: string; token: string }
type VerificationEvidence = {
  rawCount: number
  unitCount: number | null
  coveredUnits: string[]
  excluded: { reason: string; count: number }[]
}
interface LocalRootAdapter extends RootAdapter {
  resolve(ref: NodeRef): Element | null
  checkTarget(plan: Plan, path: EventTarget[]): "match" | "exclude" | "uncertain"
}
type MatchResult = {
  decision: Decision
  reasonCode?: string
  source: "direct" | "local" | "none"
  targets: NodeRef[]
  conflicts: Evidence[]
  missingUnits: string[]
  verification?: VerificationEvidence
  elapsedMs: number
  documentEpoch: string
}
type Delta = {
  sequence: number
  added: NodeRef[]
  removed: NodeRef[]
  current: MatchResult
}
interface Matcher {
  compile(bundle: FingerprintV1): Plan
  query(plan: Plan, root: RootAdapter, mode: "live" | "verify"): Promise<MatchResult>
  observe(plan: Plan, root: RootAdapter, onChange: (delta: Delta) => void): () => void
}
```

- `compile` 冻结规则，预计算依赖属性、文本、根和作用域索引。按候选摘要、策略版本和 SDK 版本缓存计划。编译期拒绝未知策略、非法操作符、超出限制的输入。CSS 在浏览器适配器首次使用前校验。`INVALID_SELECTOR` 等配置错误单独报告，不能作合法零项处理。
- `query` 只读取当前页面一次。`live` 允许业务继续等待尚未出现的目标，`verify` 输出严格的身份、唯一性与覆盖证据。等待、超时和动作由调用方管理。对于回放步骤，只有单一可靠目标、后续权限复核通过才允许执行。
- `verify` 完成查询时提供 `verification`。无法独立确定集合大小时 `unitCount=null`。客户端将该结构与 `decision`、`missingUnits` 和冲突原因合并，替换行标识后生成第 4.5 节的工具结果。不可访问时只上报原因，不伪造计数。`live` 默认省略详细证据。
- `observe` 建立订阅时即处理当前 DOM，首次回调含初始结果，随后输出新增、移除及判定变化。替换节点按移除旧句柄和新增新句柄报告。序号在同一订阅内递增，断档时重新查询。返回的注销函数可重复调用，释放最后一个订阅时清理观察器、缓存及未交付批次。
- `NodeRef` 只在当前根和文档代次内有效。跨进程只传引用，不传 DOM。宿主在目标 Frame 内解析为实际元素，过期、脱离根或被替换时返回 `null`。跨文档导航后由宿主重建适配器和订阅。重复订阅同一区域共享底层观察器。

接入方可以单次核对一个页面，也可以只调用 `observe` 持续消费变化。下例展示订阅和释放过程，`renderPreview`、`attachBlock` 和 `showDecision` 由接入方实现。为每个已接管的元素保存撤销函数，节点脱离文档后也可以解除关联。首次事件的同步判断见第 5.5 节。

```ts
import { matcher, createDOMAdapter, type NodeRef } from "@re-anchor/matcher"

const root = createDOMAdapter(document)
const plan = matcher.compile(fingerprint)

// 单次预览。展示全部命中、冲突和未覆盖行。
const preview = await matcher.query(plan, root, "verify")
renderPreview(preview)

// 用户启用屏蔽示例时单独建立订阅。observe 自带首次扫描。
const releases = new Map<string, () => void>()
const key = (r: NodeRef) => JSON.stringify([r.rootId, r.epoch, r.token])
const stop = matcher.observe(plan, root, ({ added, removed, current }) => {
  for (const ref of removed) {
    releases.get(key(ref))?.()
    releases.delete(key(ref))
  }
  for (const ref of added) {
    const node = root.resolve(ref)
    if (node && !releases.has(key(ref))) releases.set(key(ref), attachBlock(node))
  }
  showDecision(current)
})

function disableBlocking() {
  stop()
  for (const release of releases.values()) release()
  releases.clear()
}
```

只有逐个核实身份的目标可进入 `targets` 和 `added`。集合中个别行冲突时，已证实的其他行可供实时使用，整体结果仍报告未通过。目标失去可信依据时必须发出 `removed`。回放和发布不能把部分成功视为整体通过。测试中心只在 SDK 返回后由独立判定器将节点映射为预期对象。

### 5.3 求解顺序与置信边界

1. **作用域与就绪。** 校验页面、根链和区域。先从独立的行容器或业务状态产生期望集合，再查询按钮。就绪判断不可依赖待测选择器。否则一旦 CSS 失效，就会错误地一直等待。实时模式下未展开包裹返回 `waiting`。复验等待超时返回未验证的原因。
2. **快速查询。** 优先在小区域执行候选 CSS，去重并保留各路径证据。核对区域、交互角色、目标身份、排除条件和组内覆盖。唯一 CSS 命中也要核对，不能把落到同一位置的另一件商品当成原商品。
3. **局部自适应。** 直接结果不可靠时，只在已确认区域及同类行内按角色、稳定属性和名称扩充候选。必选键缺失、越过边界、命中排除条件直接淘汰。可选特征按 `Σ(权重 × 相似度) / Σ已存特征权重` 打分，缺失证据记零。身份属性采用精确比较，名称可归一化比较，结构只作辅助。不能把排除条件降级为扣分项。
4. **决策。** 首轮实验参数建议单目标分数至少 0.85、领先次名至少 0.15，前置动作分别提高到 0.92 和 0.20。至少两种独立证据成立。分数只用于排序和拒绝模糊结果，不表示统计概率。阈值随策略版本固定，用例回归后调整。单目标并列时返回 `uncertain`。集合按行分别求解，同一个节点不得分配给两行。无独立行条件的集合不声称已证实完整覆盖。
5. **解释结果。** 保留原始 CSS 命中、排除对象、回退方式与最终核对结果。示例数据由 3 行变成 4 行且逐行正确时返回 `matched`。三项中混入一个地址按钮，先报告原始误命中和漏命中。若独立证据能恢复正确对象，记录 L1 结果，否则保留异常。列表明确为空且允许空集时返回 `empty`。身份已消失、无法判断数据是否齐全时转人工复核，不向模型要求制造缺失对象。

#### 身份检查与排名规则

**身份在 L0 和 L1 共用。** 先从独立业务行和就绪状态建立期望，再查按钮。若确认原键存在且唯一，候选必须属于该行。列表已完整加载但指定键不存在时返回 `mismatch / OBJECT_MISSING`，停止替代和修复。键本身不可读、非唯一、分页或虚拟列表导致可见集合不完整时，返回 `uncertain / IDENTITY_UNPROVEN` 或 `COVERAGE_UNPROVEN`。仍处于加载期先返回 `waiting`。有证据证明业务对象存在、仅按钮或定位结构改动时，才能进入定位异常分析。

**固定证据分母。** [树比较实测](research/locator-reuse.md#healenium)中仅删除 A 就能让 B 的得分升至 1。SDK 按已发布指纹的权重总和归一化，不随本次候选数、当前最大路径相似度或剩余可见字段重算。`dom-v1` 的初始比较器如下。

| 特征 | 处理规则 | 限制 |
| --- | --- | --- |
| 所属根、区域、业务身份、必选角色与排除条件 | 先通过再参与排序。业务键保留原始大小写、标点和前导零 | 不以位置、字符串相似或模型推测替代身份。 |
| 可访问名称和短文案 | 空白和 Unicode 归一化后精确比较，保留「编辑」「更多」。 | 同一文案派生的可见文本和可访问名称只算一组证据。 |
| 稳定属性与局部祖先 | 属性按已保存条件比较。祖先关系在已确认区域和当前行内验证，越界不参与。 | 动态生成的 class、详情 DOM ID 和全局路径不独立证明身份。 |
| 行序和几何 | 除用户明确指定位置外，只在显式诊断中显示。 | 实时监听不做全页几何邻域遍历，避免强制布局。 |

**候选排序。** 先去重再按行保留前两名。唯一候选仍要达到最低分和独立证据要求。若最高分 0.96、次高 0.93，分差只有 0.03，拒绝自动选择。若引入剪枝，只有在已有两名完整得分且某候选的得分上限严格小于当前第二名时才跳过。上限等于第二名时保留并列证据。不可只按第一名剪枝，避免把真实的近似并列误判为唯一。

**预算与可复验性。** 同一输入改变 DOM 枚举顺序，结果集合与冲突原因应保持一致。预算用尽而仍有影响结论的候选未检查时报告 `uncertain / BUDGET_EXCEEDED`，分批继续，禁止将部分结果当作完整。单项执行和集合完整性分别校验。历史对象仅用于展示变化。

### 5.4 决策解释与诊断

| 返回值 | 例子 | 消费方行为 |
| --- | --- | --- |
| `matched` | 按当前商品行逐一找到唯一编辑按钮且未混入排除对象 | `direct` 表示 L0 直接匹配，`local` 表示至少一个对象使用 L1。记录证据，均不改写指纹。 |
| `waiting` | 抽屉没展开、列表正在加载 | 实时模式继续观察。复验到期仍未就绪时记待复核，最终目标未验证。 |
| `empty` | 页面明确显示没有商品，意图允许空集 | 正常空集，记录无正样本，不更新基准。 |
| `uncertain` | 两个候选证据并列，或行身份不可区分 | 展示冲突与缺失特征。停止有歧义的前置动作。 |
| `mismatch` | 确认指定对象缺失，或页面就绪且预期行存在但仍漏选或误选 | 保存差异。依据第 6.5 节区分对象缺失和真正的定位异常。 |
| `unavailable` | 子 Frame 无代理、根不可达、文档已失效 | 标记失败层、原因和可恢复性。重建上下文后再查，不猜测替代目标。 |

检测到异常时保留 `stage、reasonCode、rootHop、unitRef、featureScores、runnerUpGap` 和原始命中、排除与最终集合的差异。以第 3 节样例为例，CSS 命中 0 项时，若按钮名称、业务属性、商品行祖先三项仍在，得分为 `(4+3+3)/10 = 1`。失去业务属性后得分降到 `(4+0+3)/10 = 0.7`，不能靠仍有「编辑」文字选中。被排除的地址按钮即使得分高也不入选。

实时路径默认只组装状态变化和轻量计数。测试、显式诊断与失败复验才按需保留有上限的逐候选轨迹。完整 DOM、业务文本与测试预期不进入通用诊断日志。只有业务层可以决定是否将脱敏证据交给 AI。

### 5.5 持续观察与屏蔽

每个文档和开放根共享观察器，将变化按受影响容器合并，用属性依赖索引筛选相关指纹。新增、删除、文本和结构变化分别使受影响区域失效。对兄弟关系或整组条件扩大到对应列表。导航、根重建或无法定位影响范围时才重扫。监听变化前后各核对一次代次，丢弃失效批次。设计上避免为每个节点变更全页计算布局，读取几何与绘制分开。对只发生样式变化的目标补充可见性检查。

**屏蔽体验**独立消费命中结果。宿主先为相关根安装指针和键盘事件的捕获监听，再建立观察订阅。捕获阶段复核已登记目标，遇到尚未完成增量计算的新节点时调用 `root.checkTarget(plan, event.composedPath())`。仅核验本地事件路径和所属行，复用必要条件、排除项和可验证的根链。禁止等待异步查询、跨 Frame 消息或网络。证据不足、超出检查范围或存在歧义时返回 `uncertain`，记录风险并触发局部复查，不扩大到整个 iframe 或整行。`match` 由屏蔽示例阻止操作，`exclude` 保持可用。对标准答案中应拦却触发回调的目标，即使当时返回不确定，也计入漏拦。

屏蔽示例登记原始可操作状态，解除规则时只恢复自身改变的状态。节点替换或规则重叠时按引用计数管理。页面自身脚本调用与未获权限的文档不在示例保证内。

**测量方案。** 固定硬件与发布构建，分别记录首次扫描、一次增量处理、目标插入到可阻止操作的时间、误拦和漏拦。以 1,000 行、20 次重绘和多规则并发作首轮压力样例。建议将增量计算 P95 低于 8 ms 作为初始调优目标，列出 P50、P95、最大值和超预算次数。真实点击与键盘激活需从元素出现开始重复测试。耗时达标不能抵消一次错误业务回调。预算未通过实测前不作为性能承诺。

<a id="replay"></a>

## 6. 回放、调度和自愈

### 6.1 浏览器控制权

工作台状态和调度状态分开。主进程维护唯一控制权，工作区切换和执行许可串行处理。流程中任何异步回执都要检查 `runId` 与当前控制权代次。UI 仅渲染可执行操作。直接发送不符合状态的 IPC 也会被拒绝。

| 状态 | 允许行为 | 退出条件 |
| --- | --- | --- |
| 浏览与采集 | 业务操作、录制、预览、屏蔽示例 | 结束或取消录制，保存或保留草稿，用户主动进入其他工作区 |
| 回放待命 | 查阅路径、候选、授权、版本、领取已到期任务 | 取得执行许可，或用户离开 |
| 执行或暂停 | 只读查看、暂停、继续、终止 | 成功、明确失败、阻塞或取消完成。暂停保留控制权 |
| 修复待确认 | 对比证据、调整、验证、接受、拒绝 | 候选留存，验证时单独取得执行许可。不得自动覆盖 |
| 测试用例集 | 仅运行指定夹具或静态快照 | 退出前取消或结束测试，销毁测试视图 |

从录制完成到执行之间显示风险清单。授权绑定 `envId + 入口 + 路径与参数摘要 + 风险修订 + once/schedule`。任何前置目标、参数、顺序或生效范围变化均使授权失效。用户可纠正模型误判并查看差异。一次性授权在领取本次运行时消费。已确认的最终目标变化无需添加一次业务动作。

Electron 启动时取得本机单实例锁，生成 `clientInstanceId`。每次改变工作区递增 `workspaceEpoch`，进入回放区后才上报可执行状态。Java 保存最后心跳和代次，只接受持有当前运行的实例上报进度。领取时同时核对客户端与 Java 两侧状态。心跳是失联检测手段，不能替代用户授权或浏览器互斥。暂停仍占用执行权，用户终止时由主进程先撤销本地执行许可，再向 Java 同步结果。

### 6.2 动作提交与丢失回执

```text
核验工作区和授权 → 检查登录 → 打开入口 → 等待前置状态
    → 唯一定位 → 确认仍然可操作 → 记录即将发出 → 执行动作
    → 观察后置条件 → 下一步或最终目标核对
```

- 导航、SPA 路由、弹窗和异步列表用预期条件驱动。动作前预先订阅文档变化，避免错过快速导航。滚动至目标后重新核验关联行、角色、可用性、遮挡与文档代次。动作提交前若节点失效，可重新定位。提交后只能重试观察。确认的状态无法到达时记录失败步骤和最后证据。
- 简单交互在目标 Frame 内执行。站点依赖真实指针序列时，使用独立输入适配器，将目标矩形逐层映射到视图坐标，核验缩放、裁剪、滚动、遮挡和焦点后由宿主发送鼠标或键盘输入。参考 [WebContents 输入接口](https://www.electronjs.org/docs/latest/api/web-contents)。映射不可验证、焦点已变或需要跨新标签页时停止，不能退化成猜测坐标点击。
- 登录页、业务对象不存在、加载超时、根不可达、规则语法错误、匹配歧义分别记录。示例订单缺失应停止在第 4 步，结果为 `STEP_NOT_FOUND`，`targetChecked=false`，`hitCount=null`。到达目标区域、验证成功执行但零命中才记 `0`。终止请求撤销后续许可、注销观察和定时器。已经发给网站的动作不能撤回，记录是否观测到结果。

**持久化边界。** 对每个可能产生副作用的步骤，Electron 在真实动作之前调用 Java 写入 `DISPATCH_INTENT`。Java 以 `runId + stepNo` 保证唯一，在事务中校验当前执行权、修订、授权及前一步结果，提交后才允许该次调用继续。Electron 在发出前再次核对工作区代次、文档和目标，一个步骤只允许一个本地执行者。动作回执和后置断言分别更新 `SENT` 和 `VERIFIED`。重复的 HTTP 成功回包只说明记录存在，不能成为第二次点击许可。

数据库事务无法包住外部网站操作。若断联时可能已发出动作，立即停止后续输入，能安全观察时只核对后置条件。证据不足则保留 `OUTCOME_UNKNOWN`，将该运行转入人工复核。主进程重启、租约过期或新实例接入都不能自动重发。Java 不可达时本地终止仍有效，恢复连接后补报已有记录或以中断状态结案。

### 6.3 月度检查与补执行

Java 调度模块以任务时区保存周期、日历锚点与下次执行 UTC 时间。默认每月一次，也支持日、周和自定义天数。按原始锚点算下一期，月末不足对应日时取该月最后一天，避免 1 月 31 日之后永久漂到 28 日。通过 [Spring Scheduling](https://docs.spring.io/spring-framework/reference/integration/scheduling.html) 周期扫描到期索引，并在服务启动、客户端重连或任务配置变化时复查。

1. 到期时锁定任务和调度行，复核启用状态与当前时间，在同一事务中按任务唯一键插入或合并一条待执行记录，保留首次到期时间并更新最近到期时间。把下次执行时间推进到未来。Compose 仍运行但客户端退出时只登记，不打开页面、不运行复验或修复。若两端均关闭，则下次启动直接推算到当前时间，不逐月排队。
2. 浏览、录制和测试时只标记等待。进入回放区后按到期先后顺序一次领取一个已授权任务，检查环境、登录、当前修订与路径摘要。阻塞项保留原因，不阻塞其他符合条件的任务。运行过程中到期的同任务合并至本次定时检查覆盖范围。停用定时任务时撤销未领取项，改周期时按新锚点重算。手动运行使用独立授权，不隐式消费定时授权。
3. 主进程取得本地控制权后，Java 在一次事务内领取等待项并写入运行快照，绑定实例、工作区代次和授权。若服务拒绝，主进程释放本地控制权。成功或明确失败均形成独立记录，不产生无限重试。崩溃重启若发现未结束的运行，标为中断并检查最后动作。无法证明动作未发出时等待用户复核，不能借补执行重复提交。
4. 每次检查先运行本地验证。直接命中或 L1 找回且验证通过就结束。只有上下文齐备的定位异常启动 L2。过期登录先恢复业务登录，商品消失先核实数据，业务流程改变由用户重录。

例如，任务按上海时区每月 31 日 09:00 检查。1 月 31 日运行后一直关闭到 5 月 2 日，漏过 2 月末、3 月 31 日和 4 月 30 日。恢复时只有一条待执行项，下一到期日为 5 月 31 日。用户继续浏览时保持等待，切至回放区并满足授权条件后只执行一次。

### 6.4 修复与回退

修复草稿通过 `runId` 关联任务，保存 `baseRevision`、`positionKey` 和 `incidentKey`。`positionKey` 取失败步骤的稳定 ID 或 `target`，`incidentKey` 按第 6.5 节计算。保存原始差异、成功条件、候选依据和验证结果。模型可建议替换某个定位器，不能改任务意图、增加动作或放宽排除条件。拒绝时保留原版本与异常记录。

L1 在原有特征和参数内成功重定位且未改变动作时，可继续原授权路径。凡改写前置定位器的修复，均须先展示风险差异并获得临时验证授权，发布后原定时授权失效。最终目标修复复用未变的路径定义，按触发类型检查授权。验证需从入口完整重走，再核对当前页面和相关历史样例。候选被编辑后旧验证凭据失效。只有验证通过、用户明确接受、当前版本仍等于草稿基线才提交新版本。冲突返回 `REVISION_CONFLICT`，要求重新比较。回退复制历史内容追加新版本，保留历次证据，重新计算授权有效性。

### 6.5 从一次观察到是否修复

[Healenium 的候选复查与反馈](research/locator-reuse.md#healenium)适合用来发现可替代的定位条件。Re:Anchor 需要在原选择器仍有结果时检查误命中，并把三个阶段的数据独立保存。

- **基准**来自运行开始时冻结的已发布修订，包含确认意图、目标与前置指纹、作用范围、明确排除项和策略版本。正常运行、异常、L1 找回及用户拒绝均不更新基准。
- **观察**记录原始 CSS 集合、排除原因、当前独立预期、L1 前后差异、未验证对象和失败层。只追加到本次运行。尚未走到最终目标时保留 `targetChecked=false` 及 `hitCount=null`。
- **修复草稿**保存基线版本、失败位置、差异、候选和用户决定，绑定复验凭据。只有通过第 6.4 节全部条件，才可将草稿提交为新修订。

| 复验上下文与结论 | 下一步 | 调用修复模型 |
| --- | --- | --- |
| 登录过期、未就绪、文档失联、上下文不足、集合未加载完整或计算预算耗尽 | 恢复前提、补充证据或等待人工复核 | 否 |
| 数据明确为空且意图允许，或对象数量改变但逐行正确 | 正常结案，基准保持不变 | 否 |
| 指定商品或订单已不存在，或必需身份不能验证 | 停止，保留失败层。前置对象缺失时不检查最终按钮。 | 否 |
| 原始结果有错误，L1 按同一身份和意图找回且复核通过 | 标记本地恢复，保留原始差异 | 否 |
| 业务对象存在且上下文完整，排除与覆盖核对证明定位器失效，L1 无可信结果 | 只为失败步骤或最终目标创建一份待审修复，不能越过未完成的前置步骤。 | 仅回放区已授权的手动或定时检查 |
| 两个对象同样符合现有描述，缺乏辨别业务意图的证据 | 先向用户澄清。涉及意图变化时作为人工修订处理。 | 不自动修复 |

**候选复核。** 在同一文档和根中，重新查询候选必须指向本次验证的目标，不能只检查选择器唯一。页面重建后旧句柄无效，按业务身份和区域重新取证。集合比较每一行的对象、误选和漏选，另查禁止命中的对象。重新预览不能替代完整路径复验。

**重复分析与拒绝。** Java 对 `envId + taskId + baseRevision + 失败位置 + 原因码 + 作用域摘要 + 脱敏结构差异摘要` 规范化计算 `incidentKey`。忽略时间戳、匿名编号、临时 DOM ID 和非身份性行序，保留根链、业务身份约束与相关特征变化。同一事件只复用未决分析，拒绝过的相同候选不自动重复推荐。结构证据变化、基线升级或用户明确重试时重新分析，旧确认不迁移。复用不能重放点击或复用跨文档预览。

<a id="server"></a>

## 7. Java Spring Boot 业务服务

### 7.1 模块化单体与数据所有权

Java 21 运行一个 Spring Boot 应用。每个业务模块按 `api → application → domain` 组织，基础设施实现持久化和外部调用接口。模块通过应用服务或已提交的业务事件交互，禁止跨模块直接修改其他模块的表。保存和校验业务状态集中在 Java，浏览器状态由 Electron 确认，推理步骤由 Python 执行。

| 模块 | 核心职责 | 关键约束 |
| --- | --- | --- |
| `environment`、`collection` | 浏览器环境元数据、录制草稿、路径、意图和预览证据 | 环境绑定不可串用，文档变化废弃预览。环境删除需与客户端确认分区处理结果。 |
| `fingerprint`、`revision` | 契约校验、版本比较、发布、导出与回退 | 每次发布追加版本，只允许从预期父版本切换。 |
| `replay`、`execution` | 风险清单、授权、执行权、步骤日志和恢复 | 一次授权只消费一次，记录动作意图与后置条件，不能越过 Electron 驱动页面。 |
| `scheduler` | 日历计算、等待项合并、领取与阻塞原因 | 即使容器持续运行也要等待回放工作区。 |
| `healing` | 异常归因、修复草稿、临时验证授权、采纳或拒绝 | 定位以外的故障单独处置，只有已验证的候选可以提交。 |
| `ai` | 组装脱敏请求、任务轮次、重试预算、结果校验与过期控制 | Java 负责业务状态和工具许可，Python 负责推理，二者只走内部 HTTP。 |
| `testcase` | 快照引用、版本、预期清单、批次与报告 | 测试运行不能更新生效指纹。标准答案只交给独立判定器。 |
| `infrastructure` | MySQL、快照目录、迁移、日志、服务健康与异常映射 | 不在业务日志中记录模型正文、网页内容或凭据。 |

Spring MVC 暴露 REST API，Spring Validation 校验请求，OpenAPI 固定协议。数据库访问采用 [MyBatis-Plus 对应的 Spring Boot Starter](https://baomidou.com/en/getting-started/install/)，复杂的条件更新、行锁和批量查询显式写 SQL。使用 [Spring 声明式事务](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative.html) 包住同库业务变更。JDBC 驱动使用 [MySQL Connector/J](https://dev.mysql.com/doc/connector-j/en/connector-j-installing-maven.html)（`com.mysql:mysql-connector-j`）。Flyway 是唯一的表结构迁移入口，配套 [MySQL 模块](https://documentation.red-gate.com/flyway/reference/database-driver-reference/mysql)（`org.flywaydb:flyway-mysql`）。首次联调锁定相互兼容的框架、驱动、JDK 和测试依赖版本。

### 7.2 MySQL 持久化模型

业务库 `re_anchor` 采用 MySQL 8.4 LTS。[InnoDB](https://dev.mysql.com/doc/refman/8.4/en/innodb-introduction.html) 是 MySQL 8.4 默认的表存储引擎，负责数据与索引的存储、事务、行级锁和崩溃恢复。它随 MySQL 一起运行，无需另装服务。例如，Java 在一个事务里写入 v8、把任务生效版本从 v7 切到 v8、记录修复已采纳。任一环节失败就回滚，避免出现半发布状态。领取任务时锁定对应记录并复核状态，避免并发领取。事务只能约束库内变更，网站点击仍需按第 6.2 节处理。

Java 负责写入和版本控制。快照内容放在 Java 独占的持久卷，数据库只登记摘要与引用。浏览器分区、会话、脱敏映射及敏感参数原值不进入服务端。

- **结构与索引。** 业务主键、外键、状态、版本和查询时间使用独立列。指纹、动作、脱敏证据与修复差异使用原生 [JSON 类型](https://dev.mysql.com/doc/refman/8.4/en/json.html)。调度按 `(enabled, next_at)`、历史按 `(task_id, started_at)` 查询。高频过滤的 JSON 标量可按执行计划提取到生成列后建索引。内容摘要按第 3.3 节规范化计算，不能直接对数据库返回的 JSON 文本取摘要。
- **字符与身份。** 库字符集为 `utf8mb4`，展示文本使用 `utf8mb4_0900_ai_ci`。幂等键及需要精确比较的外部标识使用 `VARBINARY`，SHA-256 摘要使用 `BINARY(32)`。防止大小写不同的标识被合并。
- **时间。** 事件时间点使用 `DATETIME(3)`。Java 将 `Instant` 转为 UTC 日期时间后写入，读取时按 UTC 还原。数据库[默认时区](https://dev.mysql.com/doc/refman/8.4/en/time-zone-support.html)设为 `+00:00`，[Connector/J](https://dev.mysql.com/doc/connector-j/en/connector-j-connp-props-datetime-types-processing.html) 按 UTC 连接。另存任务的 IANA 时区与本地日历锚点，由 Java 计算下一次月度检查时间。

| 表 | 主键及关键字段 | 约束与读写路径 |
| --- | --- | --- |
| `environment` | `id, name, partition_key, state` | 分区标识唯一且创建后不变。删除前处理任务依赖。 |
| `task` | `id, env_id, name, active_rev, state` | 环境外键。只有提交版本的事务能改变生效指针。 |
| `path_revision` | `id, env_id, start_json, steps_json, ready_json, digest` | 有序步骤及参数引用，按环境和摘要复用。敏感值使用本地受保护引用。 |
| `revision` | `task_id, rev, parent_rev, path_id, bundle_json, draft_id, evidence_id, reason, confirmed_at` | 复合主键，追加写。保留版本化指纹和算法策略号。 |
| `draft`、`evidence` | 草稿原话、结构化意图、修订计数、候选摘要、文档代次、`context_revision`、作用域摘要、预览结果、确认状态 | 草稿与已发布版本分离。只保留脱敏证据及关联摘要。已失效证据不能用于发布。 |
| `grant_record` | `id, task_id, env_id, path_digest, mode, issued_at, revoked_at, consumed_run` | 手动单次与定时分开。授权变更有审计记录。 |
| `schedule`、`pending_run` | `task_id, cadence, zone, anchor, next_at, enabled` 及 `task_id, first_due, last_due, blocked_reason` | 各表以任务为唯一键。索引 `(enabled,next_at)`，补执行采用合并写入。 |
| `run`、`run_step` | 运行 ID、触发方式、环境、使用修订、授权、状态、原因、是否验证目标、命中明细、开始及结束时间。步骤序号、发出状态、后置证据、耗时 | `(run_id,step_no)` 唯一。按任务与时间倒序查询。历史详情只读，重新执行另建运行。 |
| `match_observation` | `run_id, position_key, attempt, baseline_rev, decision, reason_code, raw_diff, final_diff, evidence_id` | 按运行、步骤或目标与尝试序号唯一。仅记录复验运行中的观察。实时订阅不逐次落库，不修改基准。 |
| `repair` | `id, run_id, base_rev, position_key, incident_key, candidate_hash, diff, status, proof_run_id, published_rev` | 按 `incident_key` 查找未决分析和被否决候选。创建前锁定任务并复查。保留历次决定，未决建议可跨重启保留。 |
| `test_case`、`case_version` | 用例 ID、来源、名称、问题描述。版本、夹具或快照引用、基准指纹、独立答案、能力标记 | 每版预期固定，现场样本可追加。修改预期形成新版本。 |
| `suite_run`、`case_result` | 批次、引擎与策略版本、固定数据种子、环境信息、用例版本、实际集合、差异、阶段、耗时 | 批次开始冻结输入，保留历史及不适用原因。 |
| `browser_control` | 单行执行槽、客户端实例、工作区代次、活动运行、最后心跳、状态 | 领取、暂停与释放共用同一执行槽。失联待复核期间不能被其他运行覆盖。 |
| `ai_job`、`ai_turn` | 任务类型、草稿或故障关联、基线、输入摘要、状态、轮次、证据批次、允许引用的匿名编号、工具请求 ID、模型和提示词版本、用量 | `(job_id,turn_no)` 唯一。工具结果按当前轮次与请求 ID 接受一次。匿名编号无权访问 DOM，批次终止后清除可用集合。 |
| `command_receipt` | 命令类型、幂等键、请求摘要、返回资源 ID、结果码 | `(operation,idempotency_key)` 唯一。同键异参拒绝，重发只读取已提交的业务结果。 |
| `snapshot_blob` | 内容摘要、相对路径、大小、格式版本、状态 | 文件名由服务根据摘要生成。用例版本外键引用，同一内容可复用。 |

快照先写入同一卷临时文件，校验内容、大小和摘要后原子移入样本目录，再提交数据库引用。启动时核对缺失文件，无法读取时将用例标为不可运行。只清理超过保留期且确认无引用的临时文件与孤立对象。禁止客户端指定服务端文件路径。

### 7.3 事务、不重复提交与恢复

| 命令 | 一个数据库事务内必须完成 | 失败和并发处理 |
| --- | --- | --- |
| 发布或采纳修复 | 核对 `expectedRev`、确认记录、当前草稿与证据摘要。插入不可变修订，比较并切换 `active_rev`，关联修复状态并处理失效授权。 | 同一父版本只能成功一次。更新条数为 0 时整个事务回滚，返回 `REVISION_CONFLICT` 和当前版本。 |
| 授权与领取 | 核对环境、路径、风险版本和授权类型，锁定执行槽与相关任务记录，写入运行快照、消费一次性授权或关联定时授权、标记等待项。 | 若被占用返回 `CONTROL_BUSY`。未提交不准操作页面。领取回包丢失先按幂等键查询运行。 |
| 结束运行 | 写入终态、步骤证据和目标是否验证，处理等待项，释放执行槽或保留为待复核。 | 不确定的外部动作按第 6 节处理。重复完成消息不能重新触发修复。 |
| 调用 Agent | 创建任务和轮次，提交后由工作线程领取，释放数据库连接再请求 Python。结果回写时比较轮次、输入摘要、基线和当前状态。 | 超时或工作线程中断时记录待重试或结果未知。拒绝过期响应，避免跨轮覆盖或重复计费。 |

有竞争的写入使用 [InnoDB 锁定读](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html)（在显式事务内按主键执行 `SELECT ... FOR UPDATE`） 或带版本条件的更新。涉及多行时统一按执行槽、任务、调度、授权、运行的次序取所需锁。事务内不等待浏览器、用户或模型。发生死锁或锁等待超时时，应用先回滚整个事务，仅对可安全重试的数据库命令使用同一幂等键限次重试，不能连带重新调用模型或执行网页动作。以数据库中的任务状态和唯一约束实现单机排队与去重，首版无需引入消息队列、分布式锁或服务注册中心。

以任务 `T1` 为例，Agent 根据 v7 提出建议，用户已手动发布 v8。即使旧建议在当前页面预览成功，提交时基线也已过期。Java 返回冲突，保留 v8 和旧草稿，用户在 v8 上重新比较和验证后再决定是否发布。

### 7.4 客户端 API 与本地命令

工作台只调用主进程公开的类型化 IPC。主进程将业务请求发到 `http://127.0.0.1:18080/api/v1`。下表省略统一前缀，花括号为路径参数。每次请求带 `X-ReAnchor-Client` 和 `X-Request-Id`，改变状态的请求还带 `Idempotency-Key`。重试沿用原幂等键并使用新的跟踪 ID。业务结果和命令回执在同一事务提交。服务端返回资源 ID、状态、修订以及必要的下一步信息。

| 功能 | HTTP 接口 | 输入与结果 |
| --- | --- | --- |
| 发现和环境 | `GET /capabilities`、`GET /environments`、`POST /environments`、`PATCH /environments/{id}`、`DELETE /environments/{id}` | 能力协商、名称、分区引用及关联处置。实际登录与会话销毁由宿主完成。 |
| 采集草稿 | `POST /drafts`、`PUT /drafts/{id}`、`POST /drafts/{id}/evidence` | 路径、意图、候选摘要、预期草稿修订、当前文档核验结果。返回新修订或证据 ID。 |
| AI 分析 | `POST /ai-jobs`、`GET /ai-jobs/{id}`、`POST /ai-jobs/{id}/turns`、`POST /ai-jobs/{id}/cancel` | 创建返回 `202` 和任务 ID，按轮次提交用户答复或受控工具结果。 |
| 指纹与版本 | `POST /tasks/{id}/revisions`、`GET /tasks/{id}/revisions`、`GET /tasks/{id}/bundle`、`POST /tasks/{id}/rollback` | 提交确认凭据及父版本，读取版本、导出指定修订或追加回退版本。新任务从首次保存草稿时分配 ID，首发父版本为空。 |
| 授权与调度 | `POST /grants`、`POST /grants/{id}/revoke`、`PUT /tasks/{id}/schedule`、`GET /pending-runs` | 明确一次或定时、范围和摘要，返回授权及到期、等待和阻塞状态。 |
| 执行控制 | `PUT /control/session`、`POST /runs`、`GET /runs/{id}`、`POST /runs/{id}/transitions` | 上报实例及代次、领取、查看、暂停、恢复、终止和结案。停止先在本地执行，HTTP 只负责同步。 |
| 断线恢复 | `GET /control/recovery`、`GET /commands/{operation}/{key}` | 前者返回执行槽、活动或中断运行、等待项和未决修复摘要。后者按命令类型及幂等键查询回执。同键同参重发已提交的领取请求只返回原运行，不追加授权消费或点击。 |
| 步骤记录 | `POST /runs/{id}/steps/{no}/events` | 按序写入动作意图、回执及后置条件，返回已提交的步骤状态。 |
| 自愈 | `GET /repairs/{id}`、`POST /repairs/{id}/validations`、`POST /repairs/{id}/decisions` | 读取差异、领取复验运行、提交接受或拒绝。接受时检查验证运行与候选摘要。 |
| 用例与报告 | `POST /cases`、`POST /cases/{id}/versions`、`POST /suites`、`POST /suites/{id}/results`、`GET /suites/{id}` | 保存已脱敏样本和独立预期，冻结批次、保存并比较各阶段实际结果。 |

`capture.begin / mark / cancel`、`matcher.preview / observe / dispose`、`capture.step` 和 `preview.changed` 都是本地命令或事件，不能映射为远端任意操作接口。工作台即时进度来自本地执行器。服务端异步状态由主进程按需轮询，处理中短间隔、空闲时退避。重连先获取当前运行、待执行列表和未决建议，再刷新 UI，禁止按错过的通知重放动作。

错误响应统一为 `{requestId, code, message, retryable, currentRev?, stepNo?}`。`400/422` 对应结构或证据不合法，`409` 对应版本、执行权或幂等冲突，`503` 表示依赖暂不可用。业务网站的 `AUTH_EXPIRED` 引导回运营页恢复登录，`GRANT_STALE` 打开授权清单，`AMBIGUOUS` 展示冲突对象，`AI_UNAVAILABLE` 保留手动操作。HTTP 重试必须遵守本节幂等约定和第 6 节的动作边界。

<a id="deploy"></a>

## 8. 方案 B · 桌面客户端与服务端独立部署

### 本地开发入口

[启动器](../deploy/local.mjs) 调用 [Podman 数据库模块](../deploy/lib/podman.mjs)，在本机创建或复用 `re-anchor-mysql` 容器。数据库使用 MySQL 8.4、InnoDB、utf8mb4，端口仅发布到 `127.0.0.1:13316`，数据保留在 `re-anchor-mysql-data`。首次启动生成数据库凭据并创建 Podman Secret。重启前检查容器归属、监听地址和实际业务账户连接。业务服务使用口令文件，Flyway 负责迁移。

Java 和 Python 在宿主机运行，分别监听 `127.0.0.1:18080` 和 `127.0.0.1:18001`。桌面关闭后只退出本次创建的进程。回归检查为每次运行分配独立容器、临时文件系统、测试账户、端口和快照目录，结束后停止并移除测试容器。下文的全容器部署是另一套可选环境，使用独立数据卷。

### 8.1 拓扑、端口和持久化

桌面安装包携带 Electron、React 工作台、MV3 扩展和 SDK。服务端交付目录包含 `compose.yaml`、镜像清单、非敏感配置模板、数据库初始化配置和启动说明。主机需要支持 Linux 容器的 Docker 与 Compose。Java 和 Python 运行时分别进入各自镜像。关闭桌面应用不会停止 Compose，重启服务也不会替用户打开浏览器。

| 位置 | 访问入口 | 文件与责任 |
| --- | --- | --- |
| 宿主机 | Electron 主进程 → `127.0.0.1:18080` | 每个环境独立持久分区、本机敏感参数引用、草稿临时状态。客户端不持有数据库或模型密钥。 |
| `server` | 容器 `8080`，仅向宿主回环地址发布 | 读取业务数据库口令，连接 `db:3306`，通过 `http://agent:8000` 分析，独占 `snapshots` 卷。 |
| `agent` | 仅服务网络 `8000`，不发布主机端口 | 读取模型密钥，可向配置的外部供应商发送最小请求。无数据库网络、凭据和业务卷。 |
| `db` | 仅数据网络 `3306`，不发布主机端口 | MySQL 使用 `mysql_data` 卷。初始化管理员凭据仅提供给数据库容器。 |

服务名由 [Compose 网络](https://docs.docker.com/compose/how-tos/networking/) 解析。数据库只加入内部数据网络，Agent 只加入服务网络，Java 加入二者。明确写出[回环端口绑定](https://docs.docker.com/engine/network/port-publishing/)，不向局域网或公网开放。Java 对业务 API 限制 Host，拒绝网页 Origin 和跨站请求，不开启通配 CORS。主进程经受限 IPC 发送固定客户端头，写入仅接受指定内容类型和命令。网页不能通过工作台代理任意 URL。健康探针只返回最小状态。

上述措施用于约束浏览器访问，无法识别同机恶意进程。首版假设用户控制本机和 Docker 环境，无产品用户鉴权。远程部署需另行设计传输保护、身份认证、授权及数据隔离，不能通过修改端口绑定直接上线。

### 8.2 Compose 配置草案

以下示例使用 [MySQL 官方容器镜像](https://hub.docker.com/_/mysql)的首次初始化选项和数据目录。正式交付时锁定三个镜像的版本和摘要。`server` 和 `agent` 镜像需自带下述健康探针程序，服务镜像与探针均属于后续实施内容。

```yaml
name: re-anchor
services:
  db:
    image: mysql:8.4
    command: ["--character-set-server=utf8mb4", "--collation-server=utf8mb4_0900_ai_ci", "--default-time-zone=+00:00"]
    environment:
      MYSQL_DATABASE: re_anchor
      MYSQL_ROOT_HOST: localhost
      MYSQL_ROOT_PASSWORD_FILE: /run/secrets/db_admin
      MYSQL_USER: ra_app
      MYSQL_PASSWORD_FILE: /run/secrets/db_app
    secrets: [db_admin, db_app]
    volumes: ["mysql_data:/var/lib/mysql"]
    networks: [data]
    healthcheck:
      test: ["CMD", "mysqladmin", "--protocol=tcp", "--host=127.0.0.1", "--silent", "ping"]
      start_period: 30s
      interval: 5s
      timeout: 3s
      retries: 20
  server:
    image: "${RA_SERVER_IMAGE:?set RA_SERVER_IMAGE}"
    depends_on:
      db:
        condition: service_healthy
    environment:
      SPRING_DATASOURCE_URL: "jdbc:mysql://db:3306/re_anchor?connectionTimeZone=UTC"
      SPRING_DATASOURCE_USERNAME: ra_app
      RA_DB_PASSWORD_FILE: /run/secrets/db_app
      RA_AGENT_URL: http://agent:8000
      RA_SNAPSHOT_DIR: /data/snapshots
    secrets: [db_app]
    volumes: ["snapshots:/data/snapshots"]
    networks: [data, services]
    ports: ["127.0.0.1:18080:8080"]
    healthcheck:
      test: ["CMD", "/app/healthcheck"]
      interval: 5s
      timeout: 3s
      retries: 24
  agent:
    image: "${RA_AGENT_IMAGE:?set RA_AGENT_IMAGE}"
    environment:
      RA_MODEL_MODE: "${RA_MODEL_MODE:-auto}"
      RA_MODEL_KEY_FILE: /run/secrets/model_key
      RA_MODEL_PROVIDER: kimi
      RA_MODEL_ID: "${RA_MODEL_ID:-kimi-k3.1-pro}"
    secrets: [model_key]
    networks: [services]
    healthcheck:
      test: ["CMD", "/app/healthcheck"]
      interval: 5s
      timeout: 3s
      retries: 12
networks:
  data:
    internal: true
  services: {}
volumes:
  mysql_data: {}
  snapshots: {}
secrets:
  db_admin:
    file: ./secrets/db_admin
  db_app:
    file: ./secrets/db_app
  model_key:
    file: ../../.secrets/kimi.key
```

- **首次配置。** 运行 `deploy/compose/initialize.ps1`，自动补齐缺少的数据库管理员和应用账号口令文件，并在根目录创建或保留 `.secrets/kimi.key`。三个 [Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/) 源文件都需存在，关闭模型时密钥文件可留空。密钥目录只允许本机操作者读取，不提交版本库，不打入安装包或镜像。`RA_*_FILE` 由各自应用显式读取，禁止把密钥打印在启动日志中。
- **初始化与迁移。** 空卷首次启动时由镜像创建 `re_anchor` 库与 `ra_app` 账号，业务账号的权限限定在该库。管理员口令只挂载给 `db`。已有卷不会因初始化变量改变而重建账号，轮换口令需同步修改数据库账号及对应密钥文件。Java 使用 `ra_app` 进行连接校验和 Flyway 迁移。MySQL 的部分 DDL 会[隐式提交](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html)，迁移脚本应拆成可核验的小步，失败时检查实际表结构和迁移历史再修复或恢复备份。
- **依赖关系。** [Compose 健康依赖](https://docs.docker.com/compose/how-tos/startup-order/) 用于启动排序。[mysqladmin ping](https://dev.mysql.com/doc/refman/8.4/en/mysqladmin.html) 只检测 MySQL 进程响应。Java 就绪探针另行检查业务账号连接、`SELECT 1` 和 Flyway 迁移状态，限制 [Actuator](https://docs.spring.io/spring-boot/reference/actuator/endpoints.html) 暴露范围。Python 探针只检查本地进程和协议加载，不调用收费模型。模型模式分为 `off`、`fixture` 和 `external`，固定回包仅供测试并清楚标示来源。Java 启动不等待 Agent，AI 不可用时通过能力接口报告降级。

### 8.3 启停、升级与故障恢复

交付完成后在 `deploy/compose` 目录执行以下命令。首次配置后，一条 `docker compose up -d --build --wait` 启动服务端。`--wait` 等待服务运行或健康，具体行为见 [Compose 启动说明](https://docs.docker.com/reference/cli/docker/compose/up/)。

```powershell
.\initialize.ps1
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps
$headers = @{
    'X-ReAnchor-Client' = 're-anchor-electron'
    'X-Request-Id' = [guid]::NewGuid().ToString()
}
Invoke-RestMethod -Uri 'http://127.0.0.1:18080/api/v1/capabilities' -Headers $headers
```

1. **连接。** 启动桌面客户端，检查协议、模型模式、服务端版本和 SDK 支持范围。首次进入「浏览与采集」，显示等待项但不执行。缺少模型配置时仍允许手工采集、预览和保存。若 Agent 容器异常导致整体等待失败，可用 `docker compose up -d --wait db server` 确认核心服务，单独排查 Agent。
2. **停止。** 用户先结束或终止运行，确认没有未决页面动作。退出客户端只断开控制权。需要停止服务时执行 `docker compose stop`，保留持久卷。重启后以数据库状态恢复任务，重新绑定客户端实例和环境。
3. **升级。** 进入维护状态，暂停新领取、写入和快照清理，等待活动事务结束。暂停 DDL 变更，使用 [mysqldump](https://dev.mysql.com/doc/refman/8.4/en/mysqldump.html) 的 `--single-transaction --quick --no-tablespaces` 选项导出 `re_anchor` 库及 Flyway 历史表，并在同一停写窗口复制快照卷、摘要清单和版本清单。敏感配置另行保管。验证备份后更新镜像并执行迁移，先跑能力协商与一条固定用例，再开放写入。
4. **回退。** 协议与数据库兼容时可只回退应用镜像。迁移失败或数据不兼容时保持服务未就绪，保全现场，在新卷初始化数据库和账号，通过 `mysql` 客户端将同批次备份导入 `re_anchor`，恢复快照与匹配的镜像版本。核对修订、授权状态、快照摘要与待执行项后再切换。业务登录不会从数据库恢复，分区缺失时暂停相关任务并要求恢复环境。不得用清空数据库作为升级手段。

| 故障 | 可以继续的能力 | 保护与恢复 |
| --- | --- | --- |
| Python 或外部模型不可用 | 已加载指纹的 L0/L1、手动编辑、高亮、已有授权的正常检查 | 保留草稿、旧版和异常证据。AI 恢复后单独重试分析。 |
| Java 或 MySQL 不可用 | 正常浏览、已加载指纹的实时识别、内存中的编辑与预览 | 明示未同步，禁止新发布、领取或继续发出业务动作。重连后比较修订，不声称未持久化草稿可跨重启恢复。 |
| Electron 退出、进入运营区或离线 | Java 可更新到期记录，已保存的历史仍在 | 无客户端操作权时不驱动页面。未完成的动作按 `OUTCOME_UNKNOWN` 边界处理。 |
| 快照丢失、损坏或卷空间不足 | 不依赖该快照的任务仍可用 | 相应用例显示不可运行，阻止不完整引用入库。恢复文件后按摘要复核。 |
| SDK 与指纹策略不兼容 | 查看历史、运行已有兼容版本 | 给出所需版本，升级或迁移后重跑用例，不忽略未知条件。 |

本机日志关联 `requestId、jobId、runId、stepNo、revision`，按需记录耗时和结果码。服务指标区分等待项数量、模型超时和拒绝、任务冲突与未确认动作。匹配耗时在本地按批次统计，禁止每次 DOM 变化上报。测试同时检查容器日志、异常堆栈、模型追踪与备份中是否混入禁止内容。

<a id="verification"></a>

## 9. 用例工程、故障复现与验收

### 9.1 两类输入，共用判定器

**内置交互夹具。** 独立站点从固定数据种子启动，场景切换、异步延迟、排序和重绘由测试控制器管理。控制器与被测 SDK 分离，按订单、包裹、商品和动作记录期望标识。判定器在 SDK 返回后将节点映射为业务标识，核对真实交互回调。测试答案不可进入候选生成或模型上下文。变更测试版本前清理上轮事件和存储。

**现场样本。** 仅由用户点「保存现场」触发。先界定区域与干扰对象，局部提取允许的结构、属性与文本，独立标记应命中与排除的对象。默认上限建议 2,000 个节点或 512 KiB，先到为准。超限时展示截断范围，允许重新选择。删除脚本、事件属性、网络资源、活动表单值及敏感内容。以数据树存储。还原至禁止脚本和网络的隔离测试文档，不能把原网页 HTML 直接挂进受信工作台。按需保存多个版本，在 V2、V3 上跑 V1 指纹。不支持的视觉、跨源或动态能力记为不适用。

**指标。** 按用例预先定义的对象多重集合 E 与实际集合 A 计算交集、误命中 A−E 和漏命中 E−A。重复返回同一个对象也算多选。匹配准确率为完全一致的用例数除以真正执行目标匹配的用例数，分母为零显示无可用样本。流程通过率另计，例如缺失订单按预期中止可以通过流程验收，但不进入目标匹配分母。原始匹配、L1 救回、L2 通过验证、用户采纳分别统计，记录各自分母。耗时区分页面等待、规则计算、模型调用和完整复验。

### 9.2 从 PRD 到工程验证

| 验收 | 工程测试和必须保存的证据 |
| --- | --- |
| AC-01、AC-11 | 不同业务环境的本地合成登录、重启与过期，检查存储隔离。使用虚构敏感值检查模型请求、错误日志、快照及导出包。模型离线时复测本地还原。 |
| AC-02、AC-03 | 从首次点选到多轮澄清和两次确认。检查原按钮回调未触发、CSS 无效和合法零项分开、旧文档证据不能保存。 |
| AC-04、AC-05 | 普通根、同源和跨源多层 Frame、两个方向混合嵌套、异步重建。记录插入、匹配、拦截、业务回调及排除对象的时间顺序。 |
| AC-06、AC-07 | 七步回放改变行序、延迟和 ID。模拟第 4 步缺失、消息重复、取消、断连、月末、关机跨期以及调度和手动同时触发。核对动作次数和授权摘要。 |
| AC-08、AC-09 | 覆盖 3→4 正常、3→3 错一漏一、空态、未就绪。前置及最终目标分别进行 L1 和 L2，验证拒绝、修改、旧证据失效、并发冲突和回退。 |
| AC-10、AC-12 | 固定版本全量回归，追加多版脱敏样本。保留首次报告、修复前后差异、未覆盖项。打包客户端在获准的未经适配网站完成一次只读路径验证。 |

### 9.3 已有证据与适用限制

- [三项技术调研](research/locator-reuse.md)复核了 Similo2 公开结果表和 Stagehand 4.5.0 的观察流程。另用合成 DOM 两次调用 Healenium 独立树比较库，同一候选在原目标消失后从 0.928571 上升到 1。未运行完整 Healenium、Similo2 或 Stagehand 系统。相关规则及产品回归用例见第 5.3、6.5 和 9.7 节。

- [开源组件验证](experiments/reuse-probe/README.md)在 Playwright Chromium 夹具里覆盖两层跨源 iframe、Open Shadow DOM、候选换序漂移、同数错配与鼠标键盘回调。Pydantic AI 的固定回包通过三项正例，拒绝两项非法输出。两组实验独立运行，未调用外部模型、真实业务页面、正式 SDK 或 Java 后端。

- [交互原型验证](prototype/README.md)覆盖七步路径、实时屏蔽体验、调度互斥、同数错配与恢复。内置样例首次 8/10 流程通过，另两项特意使用失效规则以展示如何定位和修复。此数字只说明原型演示的初始状态。
- [Electron 实验与复现脚本](experiments/electron-probe/README.md)在 Windows 本机已有 Electron 27.3.10 上运行。不同端口的三层文档均可注入、读 Open Shadow、设置高亮并阻止模拟点选。另一次实验中，主进程经中继页、扩展服务工作线程和内容脚本完成 4/4 请求往返。仅验证了隐藏 BrowserWindow 和本机虚构站点。
- 此实验环境没有提供 `chrome.dom.openOrClosedShadowRoot`。尽管 [Chrome 文档列出这一接口](https://developer.chrome.com/docs/extensions/reference/api/dom)，Electron 兼容性需独立判断。首版对 Closed Shadow 返回明确的不可访问原因。对目标发布版本再次验证后才能调整范围。
- 尚需锁定受支持的 Electron 发行版，验证 WebContentsView、跨站点进程、同址多个 Frame、重载和扩展工作线程重启、真实指针与键盘、安装包扩展路径与 Compose 服务联调。旧版实验运行时不能作为生产依赖建议。

### 9.4 跨组件验证计划

| 验证层 | 测试方法 | 判定标准 |
| --- | --- | --- |
| 指纹契约 | 三端读取相同的 `valid/invalid` 文件，覆盖 Unicode、数组顺序、错误版本、未知排除条件与摘要 | 结构校验与规范化摘要一致。CSS 浏览器语法错误由 SDK 单独报告。 |
| 独立 SDK | 仅在普通浏览器夹具引入包，禁止外部请求。测试初始扫描、乱序变化、文档代次、卸载与多次注销。 | 无服务依赖和越界命中，订阅销毁后无回调。按第 5 节记录耗时和业务回调，不能以最终高亮代替拦截证据。 |
| Java 事务 | [验证脚本](../deploy/verify-server.mjs) 通过 Podman 创建临时 MySQL 8.4 容器，将独立数据库连接交给 JUnit 5。执行真实 Flyway 迁移，验证 JSON 往返、大小写不同的幂等键、时区转换及并发写入。 | v7 并发发布最多一次成功，同键重试取回原结果。跨三期只有一条等待项。暂停、失联、手动和定时竞争时只有一个控制权。 |
| Python 推理 | Pytest 固定模型回包，覆盖追问、只读工具、结构错误、重复候选、超时、拒绝和过期回包。 | 预算内终止，无越权动作。核对匿名字段和外发请求，验证断开模型时可手动完成。 |
| Agent 与 SDK 联调 | 同一任务依次产生 5 项含干扰、3 项正确、3 项含错选的结果，改变文档后再回送旧证据。 | 每轮使用当前页面的真实证据，错一漏一不能通过，旧结果不能生效。未确认不产生发布版本。 |
| 运行中断 | 分别在写入动作意图前、提交后、网站响应前、步骤回执后停止相关组件。 | 能确定未发出时重新核对，可能已发出时不重做，终止后无后续动作，保留处置记录。 |
| 部署恢复 | 从空卷启动、重启、停 Agent、停数据库、关闭桌面跨期、恢复同批备份，检查服务端口和卷权限。 | 仅 Java 发布回环端口。客户端关闭不执行检查。恢复后版本、用例与快照一致，缺失分区不借用其他会话。 |

### 9.5 一条贯穿所有组件的验收路径

1. 用固定模型回包模式启动 Compose，打开客户端，在隔离履约页完成七步录制，选中商品「编辑」并澄清整组意图。对照单项和逐行候选的差异，实测高亮后发布 v1。
2. 断开 Agent，在业务示例加载 v1。新增第四行、替换 DOM、移除 CSS。确认 L0 或 L1 识别正确、地址按钮仍可用、没有模型调用或版本变化。
3. 模拟跨过三个到期点。浏览期间只显示一条等待项，进入回放区后按授权运行一次。用订单缺失场景验证前置失败不会被误判为目标失效。
4. 恢复 Agent，切换到必要特征已变更的页面版本，触发 L2。先拒绝一次候选，再验证另一份候选。修改前置步骤时重新授权，完整复验并人工接受后生成 v2。
5. 在测试中心冻结用例清单，对比 v1 和 v2 的实际命中与独立预期。重启两个部署单元，核验版本、回放历史、快照与授权状态。外部模型另跑获准的脱敏样本并单列报告。

<a id="playwright"></a>

### 9.6 Playwright 的使用范围

Playwright 放在独立的开发测试工程。工作台里的「测试用例集」使用产品 SDK 与回放器运行，外部测试从用户可见的入口发起操作，独立检查最终业务对象、页面事件和报告。不能在被测回放失败时用 Playwright 代替它补点，否则会掩盖产品缺陷。

| 层级 | Playwright 驱动与观察 | 需要产品自己完成的部分 |
| --- | --- | --- |
| 单独的 Chromium 夹具 | 构造排序、同数错配、异步替换和嵌套文档，用 [FrameLocator](https://playwright.dev/docs/api/class-framelocator) 和 [Role Locator](https://playwright.dev/docs/locators) 做外部对照。 | SDK 依据实际指纹找到节点。预期清单只供判定器读取。Playwright 可进入 Open Shadow，不能据此推断普通 CSS 能穿透根。 |
| 真正的 MV3 扩展 | 使用 [Chromium 独立持久上下文](https://playwright.dev/docs/chrome-extensions) 加载测试构建，逐层替换 Frame，检查内容脚本重绑和事件拦截。 | 扩展自己发现根、建立 Port、路由预览和恢复订阅。独立测试配置目录不使用运营环境。 |
| Electron 客户端 | 从工作台触发七步回放，检查互斥、停止、重新授权和报告。按目标版本验证 [Electron 测试入口](https://playwright.dev/docs/api/class-electron)及 WebContentsView 的可观测性。 | Electron 持有执行权，产品扩展定位，产品回放器执行。自动化入口仍属实验性，官方当前列出 v32+。已有 v27 实验不能证明此组合可用。必要时用测试构建只读导出视图状态，正式安装包另做黑盒验收。 |

**避免假通过。** [自动等待](https://playwright.dev/docs/actionability)会等待元素可见、稳定和可交互。`click()` 超时可能来自遮挡或目标消失，不能单凭超时认定屏蔽成功。夹具记录元素插入、输入到达和业务回调时间，分别验证新节点首击、键盘激活、排除对象仍可操作和解除后恢复。对持续变化的页面，在明确就绪后按对象比较，禁止用第一项消除歧义。

[Trace Viewer](https://playwright.dev/docs/trace-viewer) 可用于合成测试失败后的操作与 DOM 快照对照。真实运营页不默认记录 Trace。生产安装包不打入 Playwright、测试答案或通用调试接口，SDK 实时识别不启动自动化进程。

### 9.7 专项调研形成的回归用例

下表是产品实施时的验收输入。现有证据只有[独立组件实验与源码分析](research/locator-reuse.md)，不计入产品通过率。

| 对应验收 | 固定场景 | 需要断言的结果 |
| --- | --- | --- |
| AC-03、08 | 目标 A，列表 A、B → B、A → B。分别有无稳定行 id，始终保留商品业务键。 | 换序仍选 A。删除后即使剩余候选满分也拒绝替代，禁止自动修复。 |
| AC-04、08 | 同行两个同名按钮得分接近，调换枚举顺序，分别启用与关闭剪枝。 | 均拒绝歧义，前两名和分差可复查。不得以文档顺序破同分。短文案「编辑」「更多」未被过滤。 |
| AC-08、09 | 先三项正确，后两项，随后三项中混入地址，再恢复四项正确。 | 每次比较独立预期与发布基准。错误观察不覆盖旧版，真实新增商品不会被按历史数量移除。 |
| AC-02、05、11 | 采集区域卸载、根失联、敏感区无法裁剪，或模型引用未提供的编号。 | 范围不可信时向模型发出零次页面请求。未知编号使整份候选失效，不得发布部分结果。 |
| AC-03、09 | 工具运行中替换目标节点但 URL 不变，或在另一 Frame 返回同名控件。 | 拒绝旧证据，按当前根重验。原工作区的临时编号不能用于重启后的复验。 |
| AC-07、09 | 同一故障并发到达、拒绝修复、重启后重遇。再改变前置定位器并验证。 | 同时只存在一个未决分析，不自动重复推荐同一被拒候选。前置改动重新授权，完整复验、人工确认后才发布。 |

按单项和集合分别记录原始 CSS、原始结果经约束核对、L1、L2 复验四个阶段。单列错误接受、正确拒绝、误拒绝、未验证和耗时。错误接受包括用 B 替代 A、同数错配仍判通过及有歧义仍执行动作。任何一例都必须在发布前定位原因并复测。第三方算法分数与本项目阈值不得跨实现直接比较。

<a id="delivery"></a>

## 10. 实施顺序与交付物

1. **复核选型、协议与浏览器边界。** 按第 1.1 节先验证已有实现，记录选型证据和仍需自研的差异。固定 JSON Schema、三端样例、OpenAPI 和兼容性矩阵。在拟发布 Electron 版本复跑两项宿主实验，打通视图互斥、文档重绑与跨边界交互。
2. **可独立运行的 SDK。** 交付包、类型、接入示例、独立模拟站点和判定器。完成单项与整组、L0/L1、动态观察、误命中反例、屏蔽及性能基线。
3. **Java 数据与部署基础。** 建立 MySQL 迁移、Java 模块、版本事务、草稿、授权和测试用例持久化。交付 Compose 模板、业务库与账号初始化、镜像构建、探针与故障恢复脚本。先用手动指纹跑通发布与回退。
4. **Python Agent 与采集闭环。** 接入四类任务、只读工具、上下文脱敏、用户追问、候选实测和高亮确认。用固定回包验证契约，再验证外部模型。
5. **复验和维护。** 实现步骤后置条件、月度合并、控制权交接、动作中断恢复和修复复验。分别演示前置与最终目标的修订、拒绝、过期和回退。
6. **回归和交付。** 打通现场样本、多版用例、批量报告与备份恢复。冻结镜像、依赖、SDK 策略和夹具，在全新安装环境复跑 AC-01 至 AC-12，交付启动说明、测试证据和限制清单。
