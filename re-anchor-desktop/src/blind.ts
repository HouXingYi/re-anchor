import { BrowserWindow } from 'electron'
import type { BlindCase, BlindResult } from '../../contracts/policy'
import { traces } from './ai-traces'
import { recommend, type PageIndex } from './configure'
import { sleep } from './common'
import { labView } from './lab'

const { blindCases } = require('@re-anchor/testing') as { blindCases: BlindCase[] }
export const blindList = blindCases.map(({ id, instruction, name, url }) => ({
  id,
  instruction,
  name,
  url,
}))

export function blindUrl(origin: string, id: string) {
  if (!blindList.some((s) => s.id === id)) throw Error('没有找到这个模拟页面')
  return origin + '/blind?id=' + id
}

function checkUrls(spec: BlindCase, pattern?: string) {
  let rule: RegExp | undefined
  try {
    if (pattern && pattern.length <= 1000) rule = new RegExp(pattern)
  } catch {
    /* shown as a failed URL check */
  }
  const urls = (spec.urlTests || []).map(([url, expected]) => ({
    url,
    expected,
    actual: !!rule?.test(url),
  }))
  return { urls, urlOK: urls.every((test) => test.expected === test.actual) }
}

// Never reuse the user's live browser or send expected selectors to the model.
export async function runBlind(origin: string, id: string, live: boolean): Promise<BlindResult> {
  const spec = blindCases.find((s) => s.id === id)
  if (!spec) throw Error('找不到专项样例')
  const { instruction, url, status: expectedStatus, expected, separate, combine } = spec
  const start = Date.now()
  const view = labView(origin)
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
  const trace = live ? traces.begin('blind') : undefined
  try {
    host?.contentView.addChildView(view)
    view.setBounds(bounds)
    if (host) {
      // Windows only creates the capture surface for a displayed native child.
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
      ? await recommend({ intent: instruction, url }, index, viewport, trace)
      : spec.archive
    const { groups, status, source, pattern } = advice
    const query = { instruction, groups, expected, separate, combine }
    const score = await wc.executeJavaScript('window.scoreBlind(' + JSON.stringify(query) + ')')
    const checked = checkUrls(spec, pattern)
    if (trace) {
      const differences = [
        status !== expectedStatus && '回答类型',
        !score.targetOK && '目标集合',
        !score.groupOK && '目标分组',
        score.fingerprintOK === false && '指纹复查',
        !checked.urlOK && '生效网址',
      ].filter(Boolean)
      await traces.review(
        trace.id,
        differences.length ? 'rejected' : 'accepted',
        differences.length
          ? '以下项目不符合预期：' + differences.join('、')
          : '匹配结果符合专项预期。',
      )
    }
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
  } catch (error) {
    if (trace?.status === 'pending')
      await traces.finish(trace, undefined, '无法取得模拟页面，尚未向模型发送。')
    if (trace?.status === 'ok') await traces.review(trace.id, 'rejected', '模拟页面验证未完成。')
    throw error
  } finally {
    if (!wc.isDestroyed()) wc.close()
    host?.destroy()
  }
}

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
