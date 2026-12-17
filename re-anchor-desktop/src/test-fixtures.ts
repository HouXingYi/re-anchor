import { WebContentsView } from 'electron'
import type { Input } from './common'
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
  const contents = fixtureView(origin).webContents
  try {
    return await runCase(contents, origin, key, input)
  } finally {
    contents.close()
  }
}
export function fixtureView(origin: string) {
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
