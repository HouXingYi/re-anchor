import { beginAnalysis, logAnalysis, type AnalysisCall } from './analysis-diagnostics'
import { clarifyRows, localRowChoices } from './row-choices'
import type {
  TargetGroup,
  Advice,
  CaptureAttestation,
  ConfigInput,
  ConfigureRequest,
  IndexedElement,
  SelectionHint,
} from '../../contracts/policy'
import type { Page } from './browser'
import { api, id } from './common'

export type PageIndex = {
  elements: IndexedElement[]
  truncated: boolean
  selection?: SelectionHint
  reference?: SelectionHint
}
class VerificationError extends Error {}

const elementLimit = 300

function hint({ id, name, role, rect }: IndexedElement): SelectionHint {
  return { id, name, role, rect }
}

function withAttestedHints(
  index: PageIndex,
  current?: CaptureAttestation,
  reference?: CaptureAttestation,
): PageIndex {
  if (!current && !reference) return index
  const candidates = new Map(index.elements.map((item) => [item.id, item]))
  for (const proof of [current, reference]) {
    if (!proof) continue
    for (const item of [proof.selection, ...(proof.alternatives ?? [])]) {
      candidates.set(item.id, item)
    }
  }
  const selection = current ? hint(current.selection) : index.selection
  const sample = reference ? hint(reference.selection) : index.reference
  const included = new Set<string>()
  function include(key?: string) {
    const ancestry = new Set<string>()
    while (key && !included.has(key)) {
      const candidate = candidates.get(key)
      if (!candidate || ancestry.has(key)) return
      ancestry.add(key)
      key = candidate.parentId
    }
    if (included.size + ancestry.size <= elementLimit) for (const id of ancestry) included.add(id)
  }
  include(selection?.id)
  include(sample?.id)
  for (const proof of [current, reference])
    for (const item of proof?.alternatives ?? []) include(item.id)
  for (const key of candidates.keys()) include(key)
  return {
    elements: [...candidates.values()].filter(({ id }) => included.has(id)),
    truncated: index.truncated || included.size < candidates.size,
    selection,
    reference: sample,
  }
}

function missingReference() {
  return {
    status: 'clarify' as const,
    needsReference: true,
    reason: '之前点选的参考已无法核验。',
    question: '请在当前网页重新点选参考。',
    source: 'local',
    picks: [],
    unresolved: [],
  }
}

export async function recommend(
  input: ConfigInput,
  index: PageIndex,
  viewport?: string,
  entry?: AnalysisCall,
): Promise<Advice> {
  const { intent, url, draft, history } = input
  // The agent sees the current editable configuration and page evidence, never test answers.
  const request: ConfigureRequest = {
    operation: 'configure',
    intent,
    correction: input.correction,
    url,
    draft,
    ...(input.singleTarget && { singleTarget: true }),
    selection: index.selection,
    reference: index.reference,
    history: history
      ?.slice(-12)
      .map(({ role, content }) => ({ role, content: content.slice(0, 1000) })),
    elements: index.elements,
    truncated: index.truncated,
    snapshot: { viewport },
  }
  return api('/analyze', 'POST', request, entry)
}

export async function assist(page: Page, input: ConfigInput, isActive: () => boolean) {
  const call = beginAnalysis()
  try {
    return await propose(page, input, isActive, call)
  } catch (error) {
    if (!call.failure)
      logAnalysis(call.id, {
        phase: error instanceof VerificationError ? 'verification' : 'page',
        outcome: 'rejected',
      })
    throw error
  }
}
async function propose(
  page: Page,
  input: ConfigInput,
  isActive: () => boolean,
  trace: AnalysisCall,
) {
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
  const current = input.draft?.targets[input.draft.activeIndex]?.fingerprint
  const opened = input.selectedEvidenceId
    ? await page.attested(id(input.selectedEvidenceId), current)
    : undefined
  const reference = input.reference
  const referenceEvidenceId = reference?.evidenceId ? id(reference.evidenceId) : undefined
  const referenceLayerId =
    !referenceEvidenceId && reference?.layerId ? id(reference.layerId) : undefined
  const attestedReference = referenceEvidenceId
    ? await page.attested(referenceEvidenceId).catch(() => undefined)
    : undefined
  if (referenceEvidenceId && !attestedReference) {
    verifyPage()
    return missingReference()
  }
  let index: PageIndex
  let viewport: string | undefined
  const onlyOpened = !!opened && !reference
  if (onlyOpened) {
    index = {
      elements: [opened.selection, ...(opened.alternatives ?? [])],
      selection: hint(opened.selection),
      truncated: true,
    }
    viewport = opened.snapshot.viewport
  } else {
    const [found, image] = await Promise.all([
      page.command('capture.discover', {
        intent: input.intent,
        explore: !!input.correction,
        id: input.selectedLayerId,
        referenceId: referenceLayerId,
      }) as Promise<PageIndex>,
      attestedReference?.snapshot.viewport ? undefined : page.viewport(),
    ])
    verifyPage()
    if (reference && !attestedReference && !found.reference) return missingReference()
    index = withAttestedHints(found, opened, attestedReference)
    viewport =
      attestedReference?.snapshot.viewport ??
      (image && 'data:image/jpeg;base64,' + image.toJPEG(80).toString('base64'))
  }
  verifyPage()
  const answer = await recommend(input, index, viewport, trace).catch((error) => {
    verifyPage()
    // A failed request can show locally verified choices without changing the draft.
    const fallback = trace.failure && localRowChoices(input, index.elements, trace.failure)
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
  if ((input.singleTarget && groups.length > 1) || (onlyOpened && groups[0].ids.length !== 1))
    return {
      status: 'clarify',
      reason: '这一轮涉及多个独立目标。',
      question: '请说明想先配置哪一项。其他项可以在确认后继续采集。',
      source: advice.source,
      traceId: advice.traceId,
      picks: [],
      unresolved: [],
    }
  if (onlyOpened) {
    const chosen = await page.attested(groups[0].ids[0])
    verifyPage()
    return { ...advice, picks: [chosen.pick], unresolved: [] }
  }
  if (referenceEvidenceId) {
    const confirmed = await page.attested(referenceEvidenceId).catch(() => undefined)
    verifyPage()
    if (!confirmed) return missingReference()
  }
  const verifiedLayer =
    current &&
    input.singleTarget &&
    input.verifiedLayerId &&
    input.verifiedLayerId === input.selectedLayerId &&
    (!advice.action || advice.action === 'replace')
      ? id(input.verifiedLayerId)
      : undefined
  const resolved = await page
    .command('capture.resolve', {
      groups,
      intent: input.intent,
      ...(verifiedLayer && { selectedLayerId: verifiedLayer }),
      ...(referenceLayerId && { referenceId: referenceLayerId }),
    })
    .catch((error) => {
      if (referenceLayerId && error instanceof Error && error.message === 'STALE_REFERENCE') return
      throw error
    })
  verifyPage()
  if (!resolved) return missingReference()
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
