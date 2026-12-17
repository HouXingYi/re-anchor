/**
 * @file 离线夹具站点运行器与回归结果比对模块（Electron 主进程测试辅助）。
 *
 * 【本文件职责】
 * 1. 包装 `@re-anchor/testing` 提供的内置测试场景 `scenarios`、基线指纹 `baseline` 与本地夹具服务器 `startFixtures`。
 * 2. 提供多重集差集计算 `difference()` 与用例判定函数 `compareCase()`（区分漏选、多选、重复命中与预期为空的删除场景）。
 * 3. 创建严格隔离、屏蔽一切外网请求的沙箱 `fixtureView()`，用于在独立 `WebContentsView` 中运行冻结快照或内置 DOM 夹具重定位回归。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（仅限开发与自动化测试使用，打包便携版时由 `deploy/package-desktop.mjs` 排除）。
 * - 上游调用方：`testing/smoke.ts`、`testing/integration.ts`、`testing/test-blind.ts`、`testing/workbench-test.ts` 及单元测试 `test/lab.test.cjs`。
 * - 下游依赖：`@re-anchor/testing`、`shared/common.ts`、Electron `WebContentsView`。
 */
import { WebContentsView } from 'electron'
import type { Input } from '../shared/common'

/** 单个内置匹配回归场景的元信息定义。 */
type Scenario = { id: string; name: string; description: string; expected: string[]; group: string }

/** 本地夹具 HTTP 服务实例句柄。 */
type Site = { origin: string; origins: string[]; close: () => void }

const fixtures = require('@re-anchor/testing') as {
  scenarios: Scenario[]
  baseline: (origin: string, id: string) => Input
  startFixtures: (port?: number) => Promise<Site>
}

/** 透出 `@re-anchor/testing` 的内置场景列表、基线指纹构造函数与本地夹具站点启动器。 */
export const { scenarios, baseline, startFixtures } = fixtures

/**
 * 计算两个字符串多重集的差集 `a - b`（保留重复次数语义）。
 * @param a 被减集合（例如实际命中目标列表）。
 * @param b 减数集合（例如期望目标列表）。
 * @returns `a` 中多出或重复出现而未被 `b` 抵消的元素数组。
 */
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

/**
 * 拼装指定内置场景在本地夹具站点中的访问 URL。
 * @param origin 本地夹具站点源站地址。
 * @param key 场景 ID。
 * @param run 为 `true` 时附加 `test=1` 参数以加载自动化测试运行脚本。
 * @returns 完整夹具 URL。
 * @throws 当 `key` 不在内置 `scenarios` 中时抛出错误。
 */
export function caseUrl(origin: string, key: string, run = false) {
  if (!scenarios.some((item) => item.id === key)) throw Error('未找到内置场景')
  return origin + '/?case=' + key + '&ready=1' + (run ? '&test=1' : '')
}

/** 夹具页 `window.runFixture` 返回的单次匹配观测结果。 */
interface Observation {
  sdkVersion: string
  actual: string[]
  decision: string
  source?: string
  durationMs: number
}

/**
 * 按多重集严格比对实际命中目标与期望目标，避免「命中个数相同但重复/错选」被误判通过。
 * @param result 匹配器返回的观测结果。
 * @param expected 期望命中的目标标识数组；未提供时判定为 `UNVERIFIED`。
 * @param deleted 是否为「目标已被删除」用例（允许 `decision === 'mismatch'` 且实际命中为空）。
 * @returns 包含 `expected`、`extra`、`missing`、`passed` 与 `status` 的判定结论。
 */
export function compareCase(result: Observation, expected: string[] | undefined, deleted: boolean) {
  const extra = difference(result.actual, expected ?? [])
  const missing = difference(expected ?? [], result.actual)
  const accepted =
    ['matched', 'empty'].includes(result.decision) || (deleted && result.decision === 'mismatch')
  const passed = expected !== undefined && extra.length === 0 && missing.length === 0 && accepted
  const status = expected === undefined ? 'UNVERIFIED' : passed ? 'PASSED' : 'FAILED'
  return { expected, extra, missing, passed, status }
}

/**
 * 校验夹具页 URL 未偏移后，在页面上下文调用 `window.runFixture` 执行匹配评测。
 * @param contents 夹具视图的 `WebContents`。
 * @param url 期望的页面 URL。
 * @param args 传给夹具运行器的参数对象。
 * @returns 夹具观测结果 `Observation`。
 */
async function evaluate(
  contents: Electron.WebContents,
  url: string,
  args: Input,
): Promise<Observation> {
  if (contents.getURL() !== url) throw Error('测试页面已失效')
  return contents.executeJavaScript('window.runFixture(' + JSON.stringify(args) + ')')
}

/**
 * 在指定夹具视图中运行单个场景或冻结快照回归，同时对比纯 CSS 基线结果。
 * @param contents 沙箱夹具 `WebContents`。
 * @param origin 夹具源站。
 * @param key 场景 ID 或 `'snapshot'`。
 * @param input 指纹、快照、运行模式与可选期望值。
 * @returns 合并观测值与比对判定结果的完整报告对象。
 */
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

/**
 * 为单次回归创建临时隔离夹具视图、运行指定用例并在结束后确保释放 `WebContents`。
 * @param origin 夹具源站。
 * @param input 用例参数（传入 `snapshot` 时运行离线冻结快照重定位，否则运行内置场景）。
 * @returns 单项回归报告。
 */
export async function runCases(origin: string, input: Input) {
  const key = input.snapshot ? 'snapshot' : input.fixture || input.id || 'baseline'
  const contents = fixtureView(origin).webContents
  try {
    return await runCase(contents, origin, key, input)
  } finally {
    contents.close()
  }
}

/**
 * 创建与用户数据完全隔离的非持久化沙箱 `WebContentsView`，并通过 `webRequest` 白名单拦截除本地夹具文档和运行脚本外的一切网络请求。
 * @param origin 本地夹具服务器源站地址。
 * @returns 配置完成的隔离 `WebContentsView`。
 */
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
  // 严格阻断任何外部请求，只允许加载本机夹具的入口页面与运行器脚本。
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
