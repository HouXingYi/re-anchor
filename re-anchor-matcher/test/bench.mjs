/**
 * @fileoverview 1,000 行合成列表上的微基准性能测试脚本。
 *
 * 本文件职责：
 * - 使用 esbuild 将编译产物 `dist/index.js` 打包为压缩后的浏览器 IIFE 脚本并注入 Playwright 页面；
 * - 构造 1,000 行结构化列表并同时挂载两条不同的 `onePerUnit` 匹配规则（修改 / 查看）；
 * - 依次测量首次全量 `verify` 耗时、20 次单行节点替换后的同步 `checkTarget` 复核耗时，以及两条观察器
 *   在微任务合并下协同完成增量刷新的 P50 / P95 / Max 耗时与超过 8ms 的次数；
 * - 强制断言全部 40 个增量差异批次（2 条规则 × 20 次替换）与同步复核结果零误差，否则以非零码退出。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `pnpm --filter @re-anchor/matcher run bench` 触发执行。
 * - 下游：仅依赖公开打包入口 `dist/index.js`（对应 `src/index.ts`），验证端到端性能与行缓存加速效果。
 */

import { chromium } from 'playwright'
import { build } from 'esbuild'
import { cpus } from 'node:os'
import assert from 'node:assert/strict'

// 将 ESM 编译产物压缩打包为浏览器全局对象 `sdk`，模拟真实浏览器/扩展端运行形态
const bundle = await build({
  entryPoints: ['dist/index.js'],
  globalName: 'sdk',
  platform: 'browser',
  format: 'iife',
  minify: true,
  bundle: true,
  write: false,
})
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  // 使用本地路由拦截返回最小静态 HTML 骨架，完全隔离网络耗时与外部波动
  await page.route('http://127.0.0.1:48120/**', (route) =>
    route.fulfill({ body: '<!doctype html><body><section></section>', contentType: 'text/html' }),
  )
  await page.goto('http://127.0.0.1:48120/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const report = await page.evaluate(async () => {
    const section = document.querySelector('section')
    // 生成 1,000 行带有唯一业务键 `data-unit` 和两个操作按钮的合成列表
    section.innerHTML = Array.from(
      { length: 1000 },
      (_, i) =>
        '<article class="row" data-unit="' +
        i +
        '"><button class="change" data-command="change">修改</button>' +
        '<button class="open" data-command="open">查看</button></article>',
    ).join('')
    const adapter = sdk.createDOMAdapter(document)

    /** 构造针对指定按钮类名与文案的 `onePerUnit` 基准测试计划 */
    const plan = (key, label) =>
      sdk.compile({
        schemaVersion: 1,
        enginePolicy: 'dom-v1',
        intent: label,
        scope: { origin: location.origin, pathPrefix: '/', roots: [] },
        region: { css: 'section', cardinality: 'one' },
        units: { css: 'article', unitKey: 'data-unit' },
        target: {
          cardinality: 'onePerUnit',
          css: ['.' + key],
          must: [{ kind: 'role', equals: 'button' }],
          exclude: [],
          signals: [
            { kind: 'name', equals: label, weight: 4 },
            { kind: 'attribute', name: 'data-command', equals: key, weight: 3 },
            { kind: 'ancestor', css: '.row', weight: 3 },
          ],
        },
        verify: { ready: 'regionVisible', coverage: 'eachUnit', empty: 'reject' },
      })

    // 同时挂载两条规则，模拟页面并行监控多类操作按钮并共享底层 MutationObserver
    const rules = [plan('change', '修改'), plan('open', '查看')]
    const initial = adapter.query(rules[0], 'verify')
    let updates = 0,
      incorrect = 0
    const release = rules.map((rule) =>
      adapter.observe(rule, (delta) => {
        // 跳过建立订阅时的首帧全量回调，仅统计后续 20 次替换触发的增量差异批次
        if (delta.sequence === 1) return
        updates++
        // 每次替换一整行，每条规则都应精确报告 1 新增、1 移除、总命中仍为 1000 且决策为 matched
        if (
          delta.added.length !== 1 ||
          delta.removed.length !== 1 ||
          delta.current.targets.length !== 1000 ||
          delta.current.decision !== 'matched'
        )
          incorrect++
      }),
    )
    const intercept = [],
      redraw = []
    for (let i = 0; i < 20; i++) {
      // 按步长 43 分散挑选列表中的不同行进行克隆替换，测试行缓存的局部失效能力
      const row = section.children[i * 43]
      const next = row.cloneNode(true)
      row.replaceWith(next)
      const start = performance.now()
      // 模拟 DOM 变更后观察器尚未投递前的首击同步复核（绝不走缓存）
      if (adapter.checkTarget(rules[0], [next.firstChild, next]) !== 'match') incorrect++
      const mid = performance.now()
      // 共享 MutationObserver 回调与其微任务合并刷新均在两轮微任务内完成，无需依赖定时器
      await new Promise((resolve) => queueMicrotask(() => queueMicrotask(resolve)))
      const end = performance.now()
      intercept.push(mid - start)
      redraw.push(end - mid)
    }
    for (const stop of release) stop()

    /** 对 20 次采样耗时的升序数组提取 P50（第 10 项）、P95（第 19 项）、最大值及超 8ms 帧预算次数 */
    function summarize(values) {
      values.sort((a, b) => a - b)
      return {
        p50: +values[9].toFixed(2),
        p95: +values[18].toFixed(2),
        max: +values.at(-1).toFixed(2),
        over8ms: values.filter((x) => x > 8).length,
      }
    }
    return {
      rows: initial.targets.length,
      firstScanMs: +initial.elapsedMs.toFixed(2),
      updates,
      incorrect,
      checkTargetMs: summarize(intercept),
      observerPairMs: summarize(redraw),
    }
  })
  console.log({ cpu: cpus()[0].model, chromium: browser.version(), ...report })
  assert.equal(report.rows, 1000)
  assert.equal(report.updates, 40)
  assert.equal(report.incorrect, 0)
} finally {
  await browser.close()
}
