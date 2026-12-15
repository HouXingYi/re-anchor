# @re-anchor/matcher

独立的浏览器端 TypeScript 匹配 SDK。发布内容为 ESM 和类型声明，入口为 `dist/index.js`。SDK 只读 DOM，不发网络请求，不启动模型，不执行页面动作。浏览器应用和内置扩展使用相同的规则与评分。

## 从指纹到命中

从 `src/index.ts` 的 `compile`、`query` 和 `observe` 三个入口阅读。`compiler.ts` 校验指纹，`scope.ts` 限定查找范围，`candidates.ts` 与 `scoring.ts` 负责候选和评分，`resolve.ts` 给出判定。连续页面变化由 `observe.ts` 和 `row-cache.ts` 处理。

## 接入

在仓库根目录运行 `pnpm --filter @re-anchor/matcher build`。工作区内可声明依赖 `"@re-anchor/matcher": "workspace:*"`。独立集成时可进入本目录执行 `pnpm pack`，将生成的包作为依赖安装到接入工程，使用该工程的浏览器打包器构建。运行时需要现代浏览器支持结构化克隆、弱引用和 MutationObserver。

下例要求页面提供唯一的商品列表、每行唯一且保持原值的业务键，以及行内编辑按钮。未出现的区域保持等待。行号无法代替业务键。

```ts
import { matcher, createDOMAdapter, type FingerprintV1 } from '@re-anchor/matcher'

const fingerprint: FingerprintV1 = {
  schemaVersion: 1,
  enginePolicy: 'dom-v1',
  intent: '当前列表每行一个编辑按钮，排除地址区',
  scope: { origin: location.origin, pathPrefix: '/orders', roots: [] },
  region: { css: '[data-list="goods"]', cardinality: 'one' },
  units: { css: 'article', unitKey: 'data-item' },
  target: {
    cardinality: 'onePerUnit',
    css: ['.edit'],
    must: [{ kind: 'role', equals: 'button' }],
    exclude: [{ kind: 'ancestor', css: '.address' }],
    signals: [
      { kind: 'name', equals: '编辑', weight: 4 },
      { kind: 'attribute', name: 'data-op', equals: 'edit-item', weight: 3 },
      { kind: 'ancestor', css: '.product-row', weight: 3 },
    ],
  },
  verify: { ready: 'regionVisible', coverage: 'eachUnit', empty: 'requireEvidence', emptyCss: '.empty' },
}

const plan = matcher.compile(fingerprint)
const adapter = createDOMAdapter(document)
const report = await matcher.query(plan, adapter, 'verify')
if (report.decision === 'matched') {
  const nodes = report.targets.map(ref => adapter.resolve(ref))
  console.log(nodes.length)
}

const unsubscribe = matcher.observe(plan, adapter, delta => {
  console.log(delta.sequence, delta.current.decision, delta.added.length, delta.removed.length)
})
// 页面卸载或规则撤销时调用
unsubscribe()
```

## 规则与判断

- 当前版本只接受 `schemaVersion: 1` 和 `enginePolicy: 'dom-v1'`。编译会克隆、校验并冻结输入。浏览器适配器首次查询时验证 CSS。未知字段、策略错误和非法 CSS 会抛出异常。合法选择器没有命中时会返回诊断结果。
- `one` 表示一个目标。指定行需同时提供 `units.unitKey`、`identity: { kind: 'unitKeyEquals', key, expected }` 和 `verify.coverage: 'specifiedUnit'`。键采用原值比较。没有单位的单目标使用 `coverage: 'target'`。
- `onePerUnit` 按行枚举期望集合，再逐行验证一个目标。新增行会加入结果。重复键、键缺失、虚拟列表暴露的行数不完整等情况保留不确定性。行选择器应尽可能独立于键和按钮。页面没有暴露完整数据时无法证明分页外的对象存在。
- `many` 逐一核对直接候选。它不证明集合覆盖完整性，`verification.unitCount` 为 `null`。
- 结构相同的多个容器可用 `region.heading` 区分。例如 `{ css: ':scope > header > h2', equals: '本周热榜' }` 要求模块指定位置只有一个可见标题，规范化空白和全半角后全文相等。标题最长 80 个字符。同一范围内多个模块同时符合时返回 `AMBIGUOUS_REGION`。整块容器可以同时是目标，此时使用相同的 `region.css` 和 `target.css[0]`。原始 CSS 模式保留所有结构命中，严格预览和事件复核使用相同的标题约束。
- L0 核对直接 CSS 命中。L1 在同一个已确认区域和行中检查同类控件。排除条件、硬条件与身份在两条路径中相同。配置软特征时，以存储的全部权重为分母，要求两类独立证据。名称和同源文本只算一类。核验的得分与领先差分别需达到 0.85 和 0.15。纯 CSS 规则没有软特征恢复能力。
- `scope.roots` 按从外到内的顺序记录开放 Shadow Root 和 iframe。原生 DOM 适配器只能进入可读的同源文档。跨源文档应由接入方逐文档路由。Closed Shadow、缺失根和无法进入的文档返回不可用，不能推测内部 DOM。

## 匹配模式

| mode | 语义 |
| --- | --- |
| `specific` | 指定目标，必要时使用业务行键保留对象身份。 |
| `many` | 同类集合。按行指纹每行核对一个目标，普通集合仅匹配直接候选。 |
| `position` | 按文档顺序取第 `position` 个，位置从 1 开始。存在行定义时按行定位，否则按目标节点排序。 |
| `condition` | 检查行内的字段或属性，满足条件的行才参与匹配。 |

条件示例为 `{ css: '.stock', op: 'lt', value: '10' }`。支持 `equals`、`contains`、`lt`、`lte`、`gt`、`gte`。可传 `attribute` 读取属性值，缺省比较文本。使用 `:scope` 读取行本身。条件字段缺失、重复或数值不明确时不会按零处理。未定义行选择器时优先查看目标最近的行或列表项，再回退到直接父元素。不存在符合条件的项目时返回 `empty`。

## API 与证据

| 接口 | 用法 |
| --- | --- |
| `matcher.compile(fp)` | 返回不可变计划。计划可复用，指纹版本改变后重新编译。 |
| `matcher.query(plan, root, mode)` | 异步读取一次。默认 `verify`，另有 `live` 和只看原始命中的 `css`。等待与超时由宿主管理。 |
| `matcher.observe(plan, root, callback)` | 首帧和结果变化时回调，返回取消函数。每个引用只在原适配器及文档代次内有效。 |
| `createDOMAdapter(root)` | 创建本地适配器。其 `query` 和 `resolve` 可同步调用，已脱离页面的节点解析为 `null`。 |
| `adapter.checkTarget(plan, event.composedPath())` | 捕获阶段同步复核事件所属行，返回 `match`、`exclude` 或 `uncertain`，由接入方决定是否拦截。 |

`decision` 可为 `matched`、`waiting`、`empty`、`uncertain`、`mismatch` 或 `unavailable`。仅凭数量无法判断是否正确。查看 `source`、`reasonCode`、`missingUnits` 和 `conflicts` 判断局部恢复、证据不足或歧义。严格验证还会报告原始 CSS 数量、单位数、覆盖的行和排除计数。`verification.candidates` 最多记录 100 条候选，包含引用、原始 CSS 命中标志、总分、各信号命中与选中状态。整体未通过时，`targets` 仍可能包含能独立证明的行，最终保存仍需用户确认完整的匹配结果。

观察器按根共享、按属性依赖筛选变化。结构简单且行间独立的集合会复用未受影响行的结果。复杂选择器、外部标签、跨行变更、导航和根重建会扩大重查范围。点击同步复核及单次查询均不使用行缓存。

## 复现测试与测量

在根目录安装依赖后执行。Playwright 浏览器已安装时可跳过第一行。

```sh
pnpm --filter @re-anchor/matcher exec playwright install chromium
pnpm --filter @re-anchor/matcher typecheck
pnpm --filter @re-anchor/matcher test
pnpm --filter @re-anchor/matcher bench
```

测试使用独立的本地合成页面，覆盖身份换序与删除、同数误选、局部恢复、硬排除、证据得分、并列、等待与空态、同步核验、增量移除、退订和嵌套开放组件。

`bench` 使用压缩构建和 1,000 行合成列表，挂两条不同的匹配规则，每次替换一行，共 20 次。输出首次验证耗时、同步路径检查和两个观察器处理的 P50、P95、最大值及超过 8 毫秒的次数。计时范围不含绘制、主进程通信、网络或业务回调。脚本校验 40 个差异批次及核验结果，发现错误时退出失败。

一次本机运行使用 Chromium 145.0.7632.6、Ryzen 7 7700，首次验证 28.1 毫秒，事件同步核验 P95 为 1.0 毫秒，两个观察器合计 P95 为 1.6 毫秒，差异批次 40 个，错误 0 个。结果受机器负载、选择器、页面结构和变更范围影响。此样例未覆盖整表连续重建、多个窗口并发或真实站点的端到端输入时延。
