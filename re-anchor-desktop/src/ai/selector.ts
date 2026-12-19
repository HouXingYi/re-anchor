/**
 * @file CSS-First 选择器 Agent 单轮编排器（Electron 主进程）。
 *
 * 【本文件职责】
 * 实现极简、透明、零暗箱重试的 AI 选择器生成/改写主链路：
 * 1. 并行向扩展提取当前页面清洗后的精简 DOM 树 + 点选冻结片段（`selector.context`）与当前视口截图；
 * 2. 调用业务服务 `POST /analyze`（`operation: "selector"`）获取大模型生成的 CSS 选择器与可选 `textFilter`；
 * 3. 收到结果后仅做一次轻量浏览器实测（`selector.test`：校验 CSS 语法 + 统计此刻实时命中数），
 *    直接把真实结果（含 `liveCount === 0` 的已收起 hover 浮层）原样交回工作台渲染，绝不暗箱多轮重试。
 */
import type { SelectorAssistInput, SelectorAssistResult } from '../../../contracts/policy'
import type { Page } from '../browser/browser'
import { api } from '../shared/common'
import { beginAnalysis, logAnalysis } from './analysis-diagnostics'

type ContextResponse = { domTree: string; pickedContextHtml?: string }
type TestResponse =
  | { ok: true; count: number; rule: Record<string, any> }
  | { ok: false; syntaxError: string }

/**
 * 执行单轮 CSS 选择器 AI 协助（支持纯对话生成，也支持围绕当前点选 CSS 自由改写为单个或多个目标）。
 *
 * @param page 当前内置浏览页实例
 * @param input 工作台传入的意图、当前选择器/过滤条件与对话历史
 * @param isActive 实时检查该页是否仍为当前激活工作区页面
 */
export async function assistSelector(
  page: Page,
  input: SelectorAssistInput,
  isActive: () => boolean,
): Promise<SelectorAssistResult> {
  const trace = beginAnalysis()
  const route = page.main

  function verifyPage() {
    if (!isActive() || page.wc.isDestroyed()) throw Error('页面已变化，请在当前页面重新发送。')
    const current = page.main
    if (!route || !current) throw Error('网页与扩展的连接已断开，请刷新后再试。')
    if (
      current.tab !== route.tab ||
      current.frame !== route.frame ||
      current.documentEpoch !== route.documentEpoch ||
      input.url !== page.wc.getURL()
    )
      throw Error('页面已变化，请在当前页面重新发送。')
  }

  try {
    verifyPage()
    const [context, image] = await Promise.all([
      page.command('selector.context', {
        ...(input.selectedLayerId && { id: input.selectedLayerId }),
      }) as Promise<ContextResponse>,
      page.viewport(),
    ])
    verifyPage()

    const viewport = image && 'data:image/jpeg;base64,' + image.toJPEG(80).toString('base64')
    const pickedContextHtml = input.pickedContextHtml || context.pickedContextHtml

    const request = {
      operation: 'selector' as const,
      intent: input.intent,
      url: input.url,
      domTree: context.domTree || '',
      ...(pickedContextHtml && { pickedContextHtml }),
      ...(input.currentSelector && { currentSelector: input.currentSelector }),
      ...(input.currentTextFilter && { currentTextFilter: input.currentTextFilter }),
      ...(input.currentName && { currentName: input.currentName }),
      ...(input.currentMask && { currentMask: input.currentMask }),
      ...(input.currentPattern && { currentPattern: input.currentPattern }),
      history: input.history
        ?.slice(-12)
        .map(({ role, content }) => ({ role, content: content.slice(0, 1000) })),
      snapshot: { ...(viewport && { viewport }) },
    }

    const answer = (await api('/analyze', 'POST', request, trace)) as SelectorAssistResult
    verifyPage()

    if (answer.status !== 'ready' || !answer.selector) {
      return { ...answer, traceId: trace.id }
    }

    // 单次实时校验：仅验证 CSS 语法并统计此刻页面命中数，不做暗箱重试
    const tested = (await page.command('selector.test', {
      selector: answer.selector,
      textFilter: answer.textFilter ?? null,
      intent: answer.name || input.currentName || input.intent,
    })) as TestResponse
    verifyPage()

    if (!tested.ok) {
      return {
        ...answer,
        traceId: trace.id,
        syntaxError: tested.syntaxError,
        liveCount: 0,
      }
    }
    return {
      ...answer,
      traceId: trace.id,
      liveCount: tested.count,
      rule: tested.rule,
    }
  } catch (error) {
    if (!trace.failure) logAnalysis(trace.id, { phase: 'page', outcome: 'rejected' })
    throw error
  }
}
