# 网页元素定位、修复与 AI 候选生成的复用评估

> 这是保留的前期定位方案调研记录。运行时决策以 [V5 开源取舍](../open-source-review.md) 和 [技术设计](../technical-design.md) 为准。当前版本在人工采集及自愈时使用图文证据，在本地执行日常屏蔽。

2026-12-13 · [技术设计](../technical-design.md#reuse) · [产品验收](../prd.md) · [此前的浏览器对照](../experiments/reuse-probe/README.md)

**首版结论**　实时匹配只在业务文档内运行。三个项目都不作为生产必需依赖。可以原样调用的部分集中在隔离对照环境，业务产品保留独立的 TypeScript SDK、内置扩展、Java 状态管理与 Python 结构化推理。这里的“可直接用”指可以调用公开接口或查阅既有结果，不能据此认为它已经适配 Electron 或通过业务验收。

| 问题 | 可直接使用 | 可迁移的方法 | 必须由 Re:Anchor 实现 |
| --- | --- | --- | --- |
| Similo2 如何跨版本寻找原元素 | 公开结果表用于核对研究方法和失败类型。未选用代码或样本作为依赖。 | 多特征相似度、按可得分上限减少计算 | 身份和区域约束、同名消歧、逐行覆盖、中文短文案、实时观察 |
| Healenium 如何从旧记录中修复 | `tree-comparing:0.4.14` 可独立作为 Java 离线排序对照，已用合成数据运行 | 参考路径、候选再查询、失败反馈 | 发现“找到了但找错”、区分对象消失和结构失效、用户确认和独立样本对照 |
| Stagehand 如何把自然语言转成目标 | 可在独立受支持的浏览器夹具试用 `page.snapshot()`、`observe(明确指令)`，本次核查接口与源码 | 局部语义树、临时编号、模型选择、本地解析 | 最小化数据、跨根身份、结构化选择条件、预览与原意校验、文档失效控制 |

同一反例贯穿三项评估。V1 有 A、B 两件商品和一个同名的地址编辑按钮。先指定“只选 A”，再分别换序、删除 A、重建容器。再改为“每件商品一个”，增加 D、混入地址项。前者验证**对象身份不能迁移**，后者验证**目标集合应随当前业务数据变化**。第三方评分、模型返回的第一项和历史数量都不能充当独立标准答案。

<a id="similo"></a>

## 1. Similo2 · 排序何时有用，何时必须拒绝

### 1.1 评估对象

核对 [Similo 论文](https://doi.org/10.1145/3571855)和复现仓库 `743ddede`。仓库的[使用说明](https://github.com/michelnass/Similo2/blob/743ddede7df92814ddc3fb7f96e09bdb508e285a/WidgetLocator/readme.txt#L1-L14)描述了 Java 复现实验和站点参数。在该快照未找到覆盖仓库源码与样本的明确许可。依据 [GitHub 许可说明](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)，设计仅参考论文方法和公开结果，不复制、打包其源码、归档数据或驱动。

### 1.2 实际计算流程

1. [特征表](https://github.com/michelnass/Similo2/blob/743ddede7df92814ddc3fb7f96e09bdb508e285a/WidgetLocator/widgetlocator/WidgetLocator.java#L25-L32)声明 14 类证据。标签、name、id、可见文字、邻域文字权重各 1.5，类名、链接、替代文本、两种路径、按钮标记、位置、面积与形状各 0.5。不同类型分别使用相等判断、字符串相似、数值比例、空间距离和邻域词比较。权重是该实验的设定，不能直接作为生产概率。
2. [打分代码](https://github.com/michelnass/Similo2/blob/743ddede7df92814ddc3fb7f96e09bdb508e285a/WidgetLocator/widgetlocator/WidgetLocator.java#L575-L643)只在两边均有值时计入贡献，最终返回加权和。位置分支存在，但[读入代码](https://github.com/michelnass/Similo2/blob/743ddede7df92814ddc3fb7f96e09bdb508e285a/WidgetLocator/widgetlocator/WidgetLocator.java#L875-L983)单存 x、y。仅凭特征声明无法保证每个分支在每条数据路径上都生效。
3. [筛选与排序](https://github.com/michelnass/Similo2/blob/743ddede7df92814ddc3fb7f96e09bdb508e285a/WidgetLocator/widgetlocator/WidgetLocator.java#L490-L573)在分片中用候选可得上限与当前最高分比较，汇总排序后取第一项。对于需要分差和并列检测的引擎，只保留第一名会丢掉必要证据。即使第二名不可能反超，也可能使第一名的领先差不足。
4. [文本过滤](https://github.com/michelnass/Similo2/blob/743ddede7df92814ddc3fb7f96e09bdb508e285a/WidgetLocator/widgetlocator/WidgetLocator.java#L1446-L1469)会丢弃不足三个字符的短文本。中文「编辑」「更多」应保留，并结合所属区域、角色和业务属性判断。其[邻域获取](https://github.com/michelnass/Similo2/blob/743ddede7df92814ddc3fb7f96e09bdb508e285a/WidgetLocator/widgetlocator/WidgetLocator.java#L1298-L1402)依赖几何范围，实时路径先用所属行、标签和区块关系界定邻域，不能每次重绘都跨整页采集几何数据。

### 1.3 公开结果复核

逐行汇总作者[结果表](https://github.com/michelnass/Similo2/blob/743ddede7df92814ddc3fb7f96e09bdb508e285a/WidgetLocator/FinalResultsTable.txt)中以 `Similo:` 开头的 48 行，列含义按[判卷逻辑](https://github.com/michelnass/Similo2/blob/743ddede7df92814ddc3fb7f96e09bdb508e285a/WidgetLocator/widgetlocator/WidgetLocator.java#L365-L405)核对。总计 801 项，710 项正确，0 项未找到，91 项定位错误。此次只复核公开表格，未执行仓库的 JAR。作者还[接受部分父子路径相差一级的结果](https://github.com/michelnass/Similo2/blob/743ddede7df92814ddc3fb7f96e09bdb508e285a/WidgetLocator/widgetlocator/WidgetLocator.java#L435-L457)。因此这些数字不代表 Re:Anchor 在真实页面上的正确率、误拦率或延迟。

**设计变化。** 先验证目标身份、范围与排除条件，再排序。只对有效候选保留前两名。若旧位置仍有同名按钮而原商品已不存在，输出对象缺失或待复核。若目标是整组，按当前商品行重新建立期望集合，不能逐个寻找历史商品。具体比较规则见[主文档第 5 节](../technical-design.md#matcher)。

<a id="healenium"></a>

## 2. Healenium · 路径如何成为修复证据

评估对象是 [healenium-web 3.7.0 源码](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/pom.xml#L8-L16)、[后端快照](https://github.com/healenium/healenium-backend/blob/2ed659ce3e319ff155a483dcbe47272b758f8867/src/main/java/com/epam/healenium/service/impl/SelectorServiceImpl.java#L51-L75)和其 [Web 部署示例](https://github.com/healenium/healenium/blob/d5bb7c2e2a4944f82d0c13d123b58fabd449efc7/docker-compose-web.yaml)。Web、后端与算法包分别看 [Web 许可证](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/LICENSE)、[后端许可证](https://github.com/healenium/healenium-backend/blob/2ed659ce3e319ff155a483dcbe47272b758f8867/LICENSE)及[算法包 POM](https://repo.maven.apache.org/maven2/com/epam/healenium/tree-comparing/0.4.14/tree-comparing-0.4.14.pom)，这三处标注 Apache 2.0。范围不延伸到所有配套服务、代理产品或其他版本。

### 2.1 单项和集合走的是不同流程

| 阶段 | 代码观察 | 对本项目的影响 |
| --- | --- | --- |
| 单项查找 | [参考路径开关](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/src/main/java/com/epam/healenium/processor/GetReferenceElementsProcessor.java#L21-L62)判断等待状态、禁用项及 `NoSuchElementException`。直接返回错误商品时不会因“业务身份不符”自动进入该分支。 | 即使 CSS 成功，也要复核当前身份及上下文。 |
| 集合查找 | 可按选择器或全局启用，参见[开关说明](https://healenium.io/docs/disable_healing)。[复数处理器](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/src/main/java/com/epam/healenium/processor/HealingElementsProcessor.java#L36-L66)比较已有、新增和缺失路径，尝试修复缺失部分。 | 在逐行覆盖之外还需独立判断行是否真实存在、哪些对象被排除。不能按旧记录数补足。 |
| 获取基准 | [处理器顺序](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/src/main/java/com/epam/healenium/config/ProcessorConfig.java#L31-L48)、[直接查询](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/src/main/java/com/epam/healenium/processor/FindElementsProcessor.java#L18-L26)及[后端映射](https://github.com/healenium/healenium-backend/blob/2ed659ce3e319ff155a483dcbe47272b758f8867/src/main/java/com/epam/healenium/mapper/SelectorMapper.java#L21-L36)显示非空结果存在先保存再取参考的路径。 | 若同键写入替换参考，非空残缺结果可能污染判断。这是静态推断，尚未在整套服务上复现。确认基准与观测记录必须分开。 |
| 定位与筛选 | [HealingService](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/src/main/java/com/epam/healenium/service/HealingService.java#L61-L130)通过路径与节点相似度排序，对生成的定位器再查询，过滤失败项、非唯一项和重复节点。[默认配置](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/src/main/resources/application.conf)设分数门槛 0.6、恢复尝试数 1。 | 借鉴候选再查和重复过滤。新定位器须回指同一语义对象，只命中一个节点仍不充分。 |
| 采用候选 | [处理器](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/src/main/java/com/epam/healenium/processor/SaveHealingResultsProcessor.java#L19-L34)将优先候选加入本次结果并上报。[参考读取](https://github.com/healenium/healenium-backend/blob/2ed659ce3e319ff155a483dcbe47272b758f8867/src/main/java/com/epam/healenium/service/impl/SelectorServiceImpl.java#L61-L75)还会携带既往失败项。 | 候选只进入草稿，用户否决可阻止同一故障下反复推荐。当前运行的结果、更新测试代码和发布新指纹是三种不同操作。 |

### 2.2 直接复用的最小单元

[Web 依赖声明](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/pom.xml#L186-L193)中有独立 Java 库 `com.epam.healenium:tree-comparing:0.4.14`。本次直接调用其算法，无需启动 Selenium、数据库或 Healenium 服务。核对[Maven 源码包](https://repo.maven.apache.org/maven2/com/epam/healenium/tree-comparing/0.4.14/tree-comparing-0.4.14-sources.jar)后可定位下列逻辑。

- `LCSPathDistance.java:14–30` 计算路径最长公共子序列，`Node.java:69–75` 用标签与 id 判断节点相等。祖先的 `data-item` 不在该相等判断里。
- `PathFinder.java:64–109` 枚举新树叶路径，计算公共子序列，归一化基准取原路径长度与本次候选最大公共长度的较小值。候选集合变化会影响同一对象的得分。
- `HeuristicNodeDistance.java:11–95` 对节点类型、路径、id、类名、内部文字和其他属性分配不同贡献。这里的目标节点是按钮，祖先商品键不能自动成为按钮身份约束。

### 2.3 合成页面对照实测

**目的。** 固定旧目标为 A 的按钮，比较行顺序及候选集合变化对排名的影响。用 JDK 21 两次调用同一算法，第二次同时输出归一化基准，分数一致。测试只涉及下述树比较库，不代表 Healenium 完整系统的最终选择、阈值或网页动作。

**复现条件。** [算法 JAR](https://repo.maven.apache.org/maven2/com/epam/healenium/tree-comparing/0.4.14/tree-comparing-0.4.14.jar) 的 SHA-256 为 `605b179b54982466946c8cf84bb063b5d92fd9758ad7ea07953fe0d5d137c2a1`。使用 jsoup 1.17.2、commons-lang3 3.8.1、commons-text 1.10.0、slf4j-api 与 slf4j-simple 1.7.30。输入仅由 `html > body` 包裹下列同构行，两个变体分别保留和移除所有 section 的 id。始终保留 `data-item`。按钮 id 为空，类名和文本相同。

```html
<section data-item="A" id="row-A"><button class="edit">编辑</button></section>
<section data-item="B" id="row-B"><button class="edit">编辑</button></section>
```

1. 用 `JsoupHTMLParser` 解析旧页。取 A 的按钮到根的祖先链，按根到叶构造 `Path`，长度为 4。保持旧路径不变，分别重建新页。
2. 用 `PathFinder(LCSPathDistance, HeuristicNodeDistance)` 调用 `findScoresToNodes`。保留返回的归一化长度，再以 `getSortedNodes(scores, 1000, 0.6)` 排序。
3. 只报告返回节点中的 button 项及其父级 `data-item`。父级业务键用于标注答案，不参与人为修正分数。每栏从高到低列出候选。

| 新页行序 | 只有 data-item | 另有稳定行 id | 期望处置 |
| --- | --- | --- | --- |
| A、B | A 1.000000，B 1.000000 | A 1.000000，B 0.928571 | 只能认 A。 |
| B、A | B 1.000000，A 1.000000 | A 1.000000，B 0.928571 | 换序不能改选 B。 |
| B | B 1.000000 | B 1.000000 | A 消失，拒绝替代。 |
| B、A、D | 三者均为 1.000000 | A 1.000000，B 和 D 均为 0.928571 | 单项选 A，整组应另按行求解。 |
| 无商品 | 无按钮候选 | 无按钮候选 | 另需页面就绪与空态证据。 |

**解释。** 有行 id 时，B 的公共长度是 3。A 在场时基准为 4，移走 A 后基准降为 3，B 的路径项由 3/4 变成 3/3。B 自身并未变得更像 A。这个反例说明提高单一最低分无法保证身份正确。Re:Anchor 应先按用户确认的业务身份限定候选，评分分母固定于已发布策略，目标缺失不能改选剩余对象。

### 2.4 数据与运行边界

[页面解析与截图路径](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/src/main/java/com/epam/healenium/SelfHealingEngine.java#L124-L164)、[指标组装](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/src/main/java/com/epam/healenium/processor/FillMetricsProcessor.java#L21-L34)和[请求转换](https://github.com/healenium/healenium-web/blob/b3f7a9be4ca72e9716e75810ba28f9962f5e16b5/src/main/java/com/epam/healenium/mapper/HealeniumMapper.java#L90-L108)涉及页面内容、截图或指标。源码还存在[后端指标处理路径](https://github.com/healenium/healenium-backend/blob/2ed659ce3e319ff155a483dcbe47272b758f8867/src/main/java/com/epam/healenium/service/impl/HealingServiceImpl.java#L78-L89)。这些是静态代码路径，未做实际传输抓包。首版不把真实业务页面接入该栈。离线对照只用合成页面，独立于业务库与运行包。

<a id="stagehand"></a>

## 3. Stagehand · 让模型选证据，由本地程序生成定位条件

固定 [TypeScript SDK 4.5.0](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/sdk-ts/package.json) 所在提交 `a64ed2a8`，仓库根[许可证为 MIT](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/LICENSE)。使用 [v4 observe 说明](https://docs.stagehand.dev/v4/basics/observe)和同提交源码。未启动 Stagehand、接入付费模型或复用真实登录环境。

### 3.1 从指令到定位信息

| 步骤 | 核实到的行为 | Re:Anchor 的实现 |
| --- | --- | --- |
| 调用 | [TypeScript](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/sdk-ts/src/stagehand.ts#L264-L283) 和 [Python](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/sdk-python/src/stagehand/stagehand.py#L347-L386) 都将指令关联到浏览器页面。v4 的 `observe` 返回含 `data` 与 `metadata` 的结果。 | Python 接受结构化证据与截图，不直接操作业务网页。`matcher.observe` 是本地 DOM 订阅，和 Stagehand 同名方法用途不同。 |
| 抽取 | [快照流程](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/extension/understudy/a11y/snapshot/capture.ts#L45-L128)按 Frame 获取语义与 DOM 关系，[编号映射](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/extension/understudy/a11y/snapshot/capture.ts#L396-L438)将节点编号关联到本地路径。 | 内容脚本按已获权限的根提取有限区域，用随机短期编号关联候选。本地保留真实节点及敏感值映射。 |
| 选择 | [推理结构](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/extension/inference.ts#L34-L58)让模型返回元素编号、描述及动作信息。[映射逻辑](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/extension/services/observeService.ts#L85-L155)将有效编号解析成 XPath 候选，无法解析的编号会被跳过。 | 模型只能引用已提供的证据并建议约束，不接收动作。编号过期或缺失时使整组候选失效，禁止静默丢弃部分行后声称完整。 |
| 结果 | [输出封装](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/extension/services/observeService.ts#L158-L191)返回可供后续操作的候选及用量。本次 `observe` 本身不执行建议点击。 | 由本地转换器生成可读规则、候选 CSS 和排除条件，再用统一 SDK 实测。空候选要区分无可信建议、引用失效和已证实的业务空态。 |
| 缓存 | [缓存实现](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/extension/services/cacheService.ts#L69-L101)对范围定位及排除选项绕过缓存。[官方缓存说明](https://docs.stagehand.dev/v4/best-practices/caching)描述托管会话的服务端缓存。 | 首版只复用同一有效草稿内的分析和同一故障的未决建议。任何复用都必须重新验证当前文档，不能凭 URL 复用定位结果或确认凭据。 |

### 3.2 范围过滤不能替代脱敏

[局部截取](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/extension/understudy/a11y/snapshot/capture.ts#L153-L165)和[错误回退](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/extension/understudy/a11y/snapshot/capture.ts#L292-L304)区分定位链与普通定位器。普通定位器缩小范围失败时存在退回完整文档快照流程的分支，链式定位错误会抛出。[排除项处理](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/extension/understudy/a11y/snapshot/capture.ts#L451-L477)中普通定位失败也存在跳过路径。这不等于实测发送了整页原始 HTML，但不能把该接口作为数据外发边界。

当前扩展在内容脚本中提取受限 DOM，再由宿主提供原始视口与局部截图。截图可能包含画面上的敏感信息，DOM 的字段过滤不覆盖图片。这条通路只用于使用者发起的分析。模型不参与本地日常匹配。

### 3.3 直接使用的前提

可在独立合成站点先用 [Python 的 page.snapshot()](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/sdk-python/src/stagehand/page.py#L729-L740) 对照语义树，再用带明确指令的 `observe` 对照候选覆盖和模型用量，禁止执行返回动作。若目标环境不能加载其运行时，则将该对照标记为未验证。

其[扩展清单](https://github.com/browserbase/stagehand/blob/a64ed2a87f4128a918f8ab2dca6f59f0c5aed1a7/packages/extension/manifest.json#L1-L21)列出 Chrome 137 起的版本要求及 debugger、offscreen 等权限。[Electron 只支持部分扩展 API](https://www.electronjs.org/docs/latest/api/extensions)。当前项目的 MV3 注入实验不能证明这套运行时可加载。[浏览器配置](https://docs.stagehand.dev/v4/configuration/browser)和本地模型回调也不能替代自研扩展的脱敏与控制权检查。保留自有根链、Open Shadow 支持与 Closed Shadow 的待验证边界。
