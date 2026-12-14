import { chromium } from 'playwright'
import { build } from 'esbuild'
import { cpus } from 'node:os'
import assert from 'node:assert/strict'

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
  await page.route('http://127.0.0.1:48120/**', (route) =>
    route.fulfill({ body: '<!doctype html><body><section></section>', contentType: 'text/html' }),
  )
  await page.goto('http://127.0.0.1:48120/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const report = await page.evaluate(async () => {
    const section = document.querySelector('section')
    section.innerHTML = Array.from(
      { length: 1000 },
      (_, i) =>
        '<article class="row" data-unit="' +
        i +
        '"><button class="change" data-command="change">修改</button>' +
        '<button class="open" data-command="open">查看</button></article>',
    ).join('')
    const adapter = sdk.createDOMAdapter(document)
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
    const rules = [plan('change', '修改'), plan('open', '查看')]
    const initial = adapter.query(rules[0], 'verify')
    let updates = 0,
      incorrect = 0
    const release = rules.map((rule) =>
      adapter.observe(rule, (delta) => {
        if (delta.sequence === 1) return
        updates++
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
      const row = section.children[i * 43]
      const next = row.cloneNode(true)
      row.replaceWith(next)
      const start = performance.now()
      if (adapter.checkTarget(rules[0], [next.firstChild, next]) !== 'match') incorrect++
      const mid = performance.now()
      // The observer and its coalesced refresh both settle before the next task.
      await new Promise((resolve) => queueMicrotask(() => queueMicrotask(resolve)))
      const end = performance.now()
      intercept.push(mid - start)
      redraw.push(end - mid)
    }
    for (const stop of release) stop()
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
