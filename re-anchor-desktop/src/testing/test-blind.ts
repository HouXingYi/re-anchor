/**
 * @file 无点选自然语言盲测回归运行器（Electron 主进程测试辅助）。
 *
 * 【本文件职责】
 * 针对 `@re-anchor/testing` 中的 `blindCases` 样例集：
 * 1. 在完全隔离的 `fixtureView` 中加载模拟页面，提取页面索引 `window.indexBlind()`（并在实时模型模式下透明显示临时宿主窗口截屏）。
 * 2. 将样例指令与页面证据交给 `ai/configure.ts` 的 `recommend()`（`live: true`）或直接回放归档答案（`live: false`），绝不泄露标准答案选择器给模型。
 * 3. 在模拟页面内调用 `window.scoreBlind()` 评分，并校验生成的 URL 正则是否满足 `urlTests` 断言集。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（仅限开发与自动化测试使用，打包便携版时排除）。
 * - 上游调用方：`testing/integration.ts`（在隔离验收中执行全量归档盲测与夹具模型回放）。
 * - 下游依赖：`ai/configure.ts`（`recommend`）、`testing/test-fixtures.ts`（`fixtureView`）、`shared/common.ts`（`sleep`）、`@re-anchor/testing`。
 */
import { BrowserWindow } from 'electron'
import type { BlindCase } from '../../../contracts/policy'
import { recommend, type PageIndex } from '../ai/configure'
import { sleep } from '../shared/common'
import { fixtureView } from './test-fixtures'

const { blindCases } = require('@re-anchor/testing') as { blindCases: BlindCase[] }

/** 脱敏后的盲测样例元数据清单（不包含期望选择器与归档答案）。 */
export const blindList = blindCases.map(({ id, instruction, name, url }) => ({
  id,
  instruction,
  name,
  url,
}))

/**
 * 拼装指定盲测样例的本地夹具访问地址。
 * @param origin 夹具服务器源站。
 * @param id 盲测样例 ID。
 * @returns 对应模拟页面的完整 URL。
 * @throws 找不到对应样例 ID 时抛出错误。
 */
export function blindUrl(origin: string, id: string) {
  if (!blindList.some((s) => s.id === id)) throw Error('没有找到这个模拟页面')
  return origin + '/blind?id=' + id
}

/**
 * 使用样例预置的 `urlTests` 正反例检验模型或归档给出的 URL 规则正则是否准确匹配。
 * @param spec 盲测样例定义。
 * @param pattern 待验证的正则表达式源码（超过 1000 字符或语法非法时视为校验失败）。
 * @returns 逐条测试明细与汇总布尔值 `urlOK`。
 */
function checkUrls(spec: BlindCase, pattern?: string) {
  let rule: RegExp | undefined
  try {
    if (pattern && pattern.length <= 1000) rule = new RegExp(pattern)
  } catch {
    /* 作为失败的 URL 正则检验结果展示 */
  }
  const urls = (spec.urlTests || []).map(([url, expected]) => ({
    url,
    expected,
    actual: !!rule?.test(url),
  }))
  return { urls, urlOK: urls.every((test) => test.expected === test.actual) }
}

/**
 * 执行单个无点选盲测样例（绝不复用用户真实浏览器，也绝不将期望选择器发送给模型）。
 * @param origin 本地夹具源站。
 * @param id 盲测样例 ID。
 * @param live 为 `true` 时执行真实截图并调用 `/analyze`；为 `false` 时使用样例自带的 `archive` 结果进行离线回归。
 * @returns 包含目标命中、分组、指纹、URL 校验与耗时的完整评分对象。
 */
export async function runBlind(origin: string, id: string, live: boolean) {
  const spec = blindCases.find((s) => s.id === id)
  if (!spec) throw Error('找不到专项样例')
  const { instruction, url, status: expectedStatus, expected, separate, combine } = spec
  const start = Date.now()
  const view = fixtureView(origin)
  const wc = view.webContents
  const bounds = { x: 0, y: 0, width: 1120, height: 860 }
  const host = live
    ? new BrowserWindow({
        ...bounds,
        show: false,
        useContentSize: true,
        webPreferences: { sandbox: true },
      })
    : undefined
  try {
    host?.contentView.addChildView(view)
    view.setBounds(bounds)
    if (host) {
      // Windows 仅为已显示的原生子视图创建合成器截屏表面，使用全透明+穿透鼠标的无焦点窗口避免干扰桌面。
      host.setSkipTaskbar(true)
      host.setOpacity(0)
      host.setIgnoreMouseEvents(true)
      host.showInactive()
    }
    const local = blindUrl(origin, id)
    await wc.loadURL(local)
    if (wc.getURL() !== local) throw Error('测试页面已失效')
    const index: PageIndex = await wc.executeJavaScript('window.indexBlind()')
    const viewport = live ? await screenshot(wc) : undefined
    host?.hide()
    const advice = live
      ? await recommend({ intent: instruction, url }, index, viewport)
      : spec.archive
    const { groups, status, source, pattern } = advice
    const query = { instruction, groups, expected, separate, combine }
    const score = await wc.executeJavaScript('window.scoreBlind(' + JSON.stringify(query) + ')')
    const checked = checkUrls(spec, pattern)
    return {
      ...score,
      id,
      status,
      source,
      reason: advice.question || advice.reason,
      groups,
      pattern,
      expectedStatus,
      truncated: index.truncated,
      ...checked,
      durationMs: Date.now() - start,
    }
  } finally {
    if (!wc.isDestroyed()) wc.close()
    host?.destroy()
  }
}

/**
 * 对盲测模拟页面执行带重绘重试的视口截图并编码为 JPEG Data URL。
 * @param wc 模拟页面的 `WebContents`。
 * @returns `data:image/jpeg;base64,...` 字符串。
 * @throws 三次重试后位图仍为空时抛出错误。
 */
async function screenshot(wc: Electron.WebContents) {
  for (const delay of [60, 160, 300]) {
    await sleep(delay)
    const image = await wc.capturePage().catch(() => undefined)
    if (image && !image.isEmpty())
      return 'data:image/jpeg;base64,' + image.toJPEG(82).toString('base64')
    wc.invalidate()
  }
  throw Error('无法获取模拟页面截图，请重试。')
}
