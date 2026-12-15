import { traces } from './ai-traces'
import { WebContentsView } from 'electron'
import { api, id, type Input } from './common'
type Scenario = { id: string; name: string; description: string; expected: string[]; group: string }
type Site = { origin: string; origins: string[]; close: () => void }
const fixtures = require('@re-anchor/testing') as {
  scenarios: Scenario[]
  baseline: (origin: string, id: string) => Input
  startFixtures: (port?: number) => Promise<Site>
}
export const { scenarios, baseline, startFixtures } = fixtures
export function difference(a: string[], b: string[]) {
  const tally = new Map<string, number>()
  for (const str of b) tally.set(str, (tally.get(str) || 0) + 1)
  return a.filter((str) => {
    const n = tally.get(str) || 0
    if (!n) return true
    tally.set(str, n - 1)
    return false
  })
}
export function caseUrl(origin: string, key: string, run = false) {
  if (!scenarios.some((item) => item.id === key)) throw Error('未找到内置场景')
  return origin + '/?case=' + key + '&ready=1' + (run ? '&test=1' : '')
}

interface Observation {
  sdkVersion: string
  actual: string[]
  decision: string
  source?: string
  durationMs: number
}

// Object identities are a multiset. Matching the count alone can hide a duplicate or a wrong target.
export function compareCase(result: Observation, expected: string[] | undefined, deleted: boolean) {
  const extra = difference(result.actual, expected ?? [])
  const missing = difference(expected ?? [], result.actual)
  const accepted =
    ['matched', 'empty'].includes(result.decision) || (deleted && result.decision === 'mismatch')
  const passed = expected !== undefined && extra.length === 0 && missing.length === 0 && accepted
  const status = expected === undefined ? 'UNVERIFIED' : passed ? 'PASSED' : 'FAILED'
  return { expected, extra, missing, passed, status }
}

async function evaluate(
  contents: Electron.WebContents,
  url: string,
  args: Input,
): Promise<Observation> {
  if (contents.getURL() !== url) throw Error('测试页面已失效')
  return contents.executeJavaScript('window.runFixture(' + JSON.stringify(args) + ')')
}

async function runCase(contents: Electron.WebContents, origin: string, key: string, input: Input) {
  const spec = scenarios.find((s) => s.id === key)
  const expected = input.expected ?? (input.snapshot ? input.snapshot.expected : spec?.expected)
  const url = input.snapshot ? origin + '/empty' : caseUrl(origin, key, true)
  await contents.loadURL(url)
  const args = {
    fingerprint: input.fingerprint || baseline(origin, key),
    snapshot: input.snapshot,
    mode: input.mode,
    highlight: input.highlight,
  }
  const result = await evaluate(contents, url, args)
  const raw = input.highlight ? undefined : await evaluate(contents, url, { ...args, mode: 'css' })
  const assessment = compareCase(result, expected, key === 'deleted' && !input.snapshot)
  return {
    ...result,
    ...assessment,
    id: key,
    name: spec?.name || '现场快照',
    raw,
    stage: result.source,
  }
}

export async function runCases(origin: string, input: Input) {
  const key = input.snapshot ? 'snapshot' : input.fixture || input.id || 'baseline'
  const contents = labView(origin).webContents
  try {
    return await runCase(contents, origin, key, input)
  } finally {
    contents.close()
  }
}
export function labView(origin: string) {
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'lab-' + new URL(origin).port,
      backgroundThrottling: false,
      disableDialogs: true,
    },
  })
  view.setBounds({ x: 0, y: 0, width: 1280, height: 800 })
  const wc = view.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => e.preventDefault())
  wc.session.setPermissionRequestHandler((_w, _p, cb) => cb(false))
  wc.session.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url)
    const fixture =
      url.origin === origin &&
      url.protocol === 'http:' &&
      ((details.resourceType === 'mainFrame' && ['/empty', '/blind', '/'].includes(url.pathname)) ||
        (details.resourceType === 'script' && ['/runner.js', '/fixture.js'].includes(url.pathname)))
    callback({ cancel: !fixture })
  })
  return view
}

async function sample(input: Input) {
  if (input.source === 'fixture' || (!input.source && scenarios.some((s) => s.id === input.id)))
    return { fixture: input.id, fingerprint: input.fingerprint }
  const item = await api('/cases/' + id(input.id))
  return { ...item, fingerprint: input.fingerprint || item.fingerprint }
}

export async function showSample(contents: Electron.WebContents, origin: string, input: Input) {
  if (input.source === 'blind') {
    const { blindUrl } = await import('./blind')
    return contents.loadURL(blindUrl(origin, id(input.id)))
  }
  const data = input.snapshot ? input : await sample(input)
  if (data.snapshot && !input.fingerprint) {
    const url = origin + '/empty'
    await contents.loadURL(url)
    if (contents.getURL() !== url) throw Error('实验室页面已关闭')
    const method = input.mark ? 'markFrozen' : 'showFrozen'
    await contents.executeJavaScript('window.' + method + '(' + JSON.stringify(data.snapshot) + ')')
  } else await runCase(contents, origin, data.fixture || data.id, { ...data, highlight: true })
}

export async function runLab(origin: string, input: Input, ai = false) {
  const data = await sample(input)
  if (data.snapshot && !data.fingerprint) throw Error('样本没有可验证的指纹，已保留页面供查看。')
  if (data.snapshot && !data.snapshot.expected?.length)
    throw Error('请先在静态页面上标记正确目标。')
  let analysis
  if (ai) {
    if (!data.before || !data.snapshot) throw Error('AI 测试需要自愈样本')
    // Neither the accepted fingerprint nor the expected node IDs are model input.
    const fp = data.before.fingerprint
    analysis = await api('/analyze', 'POST', {
      operation: 'test',
      url: data.snapshot.url,
      intent: fp.intent,
      snapshot: { ...data.snapshot, expected: [], crop: undefined, rect: undefined },
      before: data.before,
      fingerprint: fp,
      candidates: [],
    })
    if (!analysis.css || analysis.question) {
      await traces.review(
        analysis.traceId,
        analysis.question ? 'skipped' : 'rejected',
        analysis.question ? '需要进一步澄清。' : '未生成可验证的选择器。',
      )
      throw Error(analysis.question || 'AI 未生成可验证的定位方案')
    }
    data.fingerprint = {
      schemaVersion: 1,
      enginePolicy: 'dom-v1',
      scope: fp.scope,
      intent: fp.intent,
      mode: analysis.mode,
      ...(analysis.condition ? { condition: analysis.condition } : {}),
      ...(analysis.position ? { position: analysis.position } : {}),
      target: {
        css: [analysis.css],
        cardinality: analysis.mode === 'specific' ? 'one' : 'many',
        must: [{ kind: 'visible', equals: true }],
        exclude: [],
        signals: [],
      },
      verify: { ready: 'documentReady', coverage: 'target', empty: 'reject' },
    }
  }
  try {
    const result = await runCases(origin, data)
    if (analysis)
      await traces.review(
        analysis.traceId,
        result.passed ? 'accepted' : 'rejected',
        result.passed
          ? '与冻结样本的预期一致。'
          : '与冻结样本预期不一致，遗漏 ' +
              result.missing.length +
              ' 项，多选 ' +
              result.extra.length +
              ' 项。',
      )
    return { ...result, id: input.id, name: data.name || result.name, analysis }
  } catch (error) {
    if (analysis) await traces.review(analysis.traceId, 'rejected', '无法在冻结页面验证。')
    throw error
  }
}
