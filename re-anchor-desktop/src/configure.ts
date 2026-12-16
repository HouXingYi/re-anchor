import { traces } from './ai-traces'
import { clarifyRows, localRowChoices } from './row-choices'
import type {
  TraceEntry,
  TargetGroup,
  Advice,
  ConfigInput,
  ConfigureRequest,
  IndexedElement,
} from '../../contracts/policy'
import type { Page } from './browser'
import { api } from './common'

export type PageIndex = { elements: IndexedElement[]; truncated: boolean }
class VerificationError extends Error {}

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
    correction: input.correction,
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
      await traces.review(
        trace.id,
        'rejected',
        e instanceof VerificationError ? e.message : '浏览器扩展未能完成目标核对。',
      )
    throw e
  }
}
async function propose(page: Page, input: ConfigInput, isActive: () => boolean, trace: TraceEntry) {
  const route = page.main
  function verifyPage() {
    if (!isActive() || page.wc.isDestroyed())
      throw new VerificationError('页面已变化，请在当前页面重新发送。')
    const current = page.main
    if (!route || !current) throw new VerificationError('网页与扩展的连接已断开，请刷新后再试。')
    // A relay reconnect sends a fresh hello for the very same document.
    if (
      current.tab !== route.tab ||
      current.frame !== route.frame ||
      current.documentEpoch !== route.documentEpoch ||
      input.url !== page.wc.getURL()
    )
      throw new VerificationError('页面已变化，请在当前页面重新发送。')
  }
  verifyPage()
  const [index, image] = await Promise.all([
    page.command('capture.discover', {
      intent: input.intent,
      explore: !!input.correction,
    }) as Promise<PageIndex>,
    page.viewport(),
  ])
  verifyPage()
  const answer = await recommend(
    input,
    index,
    'data:image/jpeg;base64,' + image.toJPEG(80).toString('base64'),
    trace,
  ).catch((error) => {
    verifyPage()
    // Only offer explicit local choices. The failed model call stays failed
    // in the audit log, with no synthetic response or automatic edits.
    const fallback =
      trace.status === 'failed' &&
      trace.error &&
      localRowChoices(input, index.elements, trace.error)
    if (!fallback) throw error
    return fallback
  })
  verifyPage()
  const { groups, ...advice } = clarifyRows(input, index.elements, answer)
  if (advice.status !== 'found') return { ...advice, picks: [], unresolved: [] }
  const available = new Set(index.elements.map((e) => e.id))
  if (
    !groups.length ||
    groups.some((g) => !g.ids.length || g.ids.some((key) => !available.delete(key)))
  )
    throw new VerificationError('AI 返回了缺失或重复的目标，请重新描述或点选。')
  const resolved = await page.command('capture.resolve', { groups, intent: input.intent })
  verifyPage()
  const fragmented = fragmentedRegion(index, groups, resolved.picks.length)
  return { ...advice, ...resolved, ...(fragmented && { fragmented }) }
}

// When one requested group became several unlike controls within a common region,
// let the model reconsider the region. Never silently replace a child with its parent.
export function fragmentedRegion(index: PageIndex, groups: TargetGroup[], count: number) {
  if (count < 2 || groups.length !== 1) return
  const [group] = groups
  const elements = new Map(index.elements.map((item) => [item.id, item]))
  const entries = group.ids.map((id) => elements.get(id)!)
  if (
    entries.some((e) => !e || e.kind === 'region') ||
    new Set(entries.map((e) => e.role)).size < 2
  )
    return
  const parents = entries.map((entry) => {
    const ancestors = new Set<string>()
    let id = entry.parentId
    while (id && !ancestors.has(id)) {
      ancestors.add(id)
      id = elements.get(id)?.parentId
    }
    return ancestors
  })
  if ([...parents[0]].some((id) => parents.every((set) => set.has(id)))) return group.name
}
