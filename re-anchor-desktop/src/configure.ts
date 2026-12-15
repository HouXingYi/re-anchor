import { traces } from './ai-traces'
import type {
  TraceEntry,
  Advice,
  ConfigInput,
  ConfigureRequest,
  IndexedElement,
} from '../../contracts/policy'
import type { Page } from './browser'
import { api } from './common'

export type PageIndex = { elements: IndexedElement[]; truncated: boolean }

export async function recommend(
  input: ConfigInput,
  index: PageIndex,
  viewport?: string,
  entry?: TraceEntry,
): Promise<Advice> {
  const { intent, url, draft, history } = input
  // The agent sees the current editable configuration and page evidence, never test answers.
  const request: ConfigureRequest = {
    operation: 'configure',
    intent,
    url,
    draft,
    history: history
      ?.slice(-12)
      .map(({ role, content }) => ({ role, content: content.slice(0, 1000) })),
    elements: index.elements,
    truncated: index.truncated,
    snapshot: { url, html: '<body></body>', viewport, expected: [] },
    candidates: [],
  }
  return api('/analyze', 'POST', request, entry)
}

export async function assist(page: Page, input: ConfigInput, isActive: () => boolean) {
  const trace = traces.begin('configure')
  try {
    return await propose(page, input, isActive, trace)
  } catch (e) {
    if (trace.status === 'pending')
      await traces.finish(trace, undefined, '未能读取当前网页，尚未向模型发送。')
    if (trace.status === 'ok')
      await traces.review(trace.id, 'rejected', '页面或目标已变化，无法核对模型返回的元素。')
    throw e
  }
}
async function propose(page: Page, input: ConfigInput, isActive: () => boolean, trace: TraceEntry) {
  const route = page.main
  function verifyPage() {
    if (
      !route ||
      !isActive() ||
      page.wc.isDestroyed() ||
      page.main !== route ||
      input.url !== page.wc.getURL()
    )
      throw Error('页面已变化，请在当前页面重新发送。')
  }
  verifyPage()
  const [index, image] = await Promise.all([
    page.command('capture.discover', { intent: input.intent }) as Promise<PageIndex>,
    page.viewport(),
  ])
  verifyPage()
  const { groups, ...advice } = await recommend(
    input,
    index,
    'data:image/jpeg;base64,' + image.toJPEG(80).toString('base64'),
    trace,
  )
  verifyPage()
  if (advice.status !== 'found') return { ...advice, picks: [], unresolved: [] }
  const available = new Set(index.elements.map((e) => e.id))
  if (
    !groups.length ||
    groups.some((g) => !g.ids.length || g.ids.some((key) => !available.delete(key)))
  )
    throw Error('AI 返回的目标与当前页面不一致，请重新描述或点选。')
  const resolved = await page.command('capture.resolve', { groups, intent: input.intent })
  verifyPage()
  return { ...advice, ...resolved }
}
