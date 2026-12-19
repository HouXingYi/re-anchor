/**
 * @file AI 辅助采集端到端编排与本地防脏核验模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 编排工作台「用自然语言描述目标 -> 发现页面证据 -> 请求模型分析 -> 本地重核验 -> 扩展解析指纹」的完整主链路：
 * 1. 收集页面证据：支持已点选的悬浮面板证据（`selectedEvidenceId`）、参考元素（`reference`）与实时 DOM 索引（`capture.discover`）+ 视口截图，
 *    并在元素总数上限（300）内优先保全已核验目标、参考元素及其完整祖先链。
 * 2. 调用业务服务 `/analyze` 获取 AI 建议，失败时按严格条件尝试本地行级降级（`localRowChoices`）。
 * 3. **本地二次核验与防脏回写**：在每次异步边界反复校验 `verifyPage()`（窗口活跃、未销毁、`tab`/`frame`/`documentEpoch`/URL 全一致），
 *    拦截 AI 编造/缺失/重复 ID、单目标约束违规、过期的悬浮参考以及被拆散为异类零碎控件的整区候选（`fragmentedRegion`）。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程。
 * - 上游调用方：`app/studio.ts`（`capture.assist` IPC 处理器调用 `assist()`）、`testing/test-blind.ts`（离线盲测复用 `recommend()`）。
 * - 下游依赖：`browser/browser.ts`（`Page` 核验/发现/解析/截图）、`shared/common.ts`（`api('/analyze')`、`id`）、
 *   `ai/row-choices.ts`（行级澄清与降级）、`ai/analysis-diagnostics.ts`（链路追踪日志）、`contracts/policy`。
 */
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
} from '../../../contracts/policy'
import type { Page } from '../browser/browser'
import { api, id } from '../shared/common'

/** 扩展 `capture.discover` 返回或组装后的页面可交互元素索引。 */
export type PageIndex = {
  elements: IndexedElement[]
  truncated: boolean
  selection?: SelectionHint
  reference?: SelectionHint
}

/** 专用于区分「本地页面/结果核验拦截」与「页面通信异常」的内部错误类型，供诊断日志分类。 */
class VerificationError extends Error {}

/** 单次发送给模型的页面索引元素硬上限，控制上下文体积并防止 413 过载。 */
const elementLimit = 300

/** 将索引元素裁剪为最小化的选中/参考提示对象。 */
function hint({ id, name, role, rect }: IndexedElement): SelectionHint {
  return { id, name, role, rect }
}

/**
 * 将已核验的悬浮目标（`current`）和/或悬浮参考（`reference`）及其候选项并入实时页面索引，
 * 在 300 元素预算内优先纳入目标、参考及其祖先链，避免截断时把关键锚点裁掉。
 *
 * @param index 实时发现的页面元素索引。
 * @param current 当前已核验的悬浮目标凭证（可选）。
 * @param reference 已核验的悬浮参考凭证（可选）。
 * @returns 合并并受限于 `elementLimit` 的新 `PageIndex`。
 */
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
  // 沿 parentId 向上收集完整祖先链；只有整条链都能放进预算时才整体纳入，保持树形上下文完整。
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

/** 构造「参考元素已失效，需用户重新点选参考」的标准本地澄清响应。 */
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

/**
 * 组装脱敏的配置请求并调用业务服务 `POST /analyze` 获取模型建议。
 * 仅发送用户意图、当前可编辑草稿、截断后的近 12 轮对话、页面元素索引与视口图，绝不传入测试标准答案或内部层级 ID。
 *
 * @param input 工作台传入的配置输入。
 * @param index 整理完毕的页面元素索引。
 * @param viewport 可选的 JPEG Data URL 视口截图。
 * @param entry 可选的链路追踪上下文。
 * @returns 模型（或测试夹具）返回的建议 `Advice`。
 */
export async function recommend(
  input: ConfigInput,
  index: PageIndex,
  viewport?: string,
  entry?: AnalysisCall,
): Promise<Advice> {
  const { intent, url, draft, history } = input
  // Agent 只能看到当前可编辑草稿与页面证据，绝不会收到任何测试答案或扩展内部 layerId。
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

/**
 * AI 辅助采集主入口：初始化链路追踪上下文、调用 `propose()` 执行采集与核验，并在未由 API 层记录故障时补充阶段诊断日志。
 *
 * @param page 当前内置浏览页实例。
 * @param input 工作台发送的 AI 辅助配置入参。
 * @param isActive 实时检查该浏览页是否仍为当前激活工作区页面的回调函数。
 * @returns 经过本地重新核验与指纹解析的最终响应对象（可直接安全渲染到草稿）。
 */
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

/**
 * 执行单轮 AI 辅助采集的完整状态机：证据收集 -> 模型请求（含离线行级兜底）-> 本地二次核验 -> 指纹解析。
 * @param page 当前浏览页。
 * @param input 配置入参。
 * @param isActive 页面激活状态检查函数。
 * @param trace 当前轮次的诊断追踪上下文。
 * @returns 已核验的采集/澄清/更新结果。
 */
async function propose(
  page: Page,
  input: ConfigInput,
  isActive: () => boolean,
  trace: AnalysisCall,
) {
  const route = page.main

  /**
   * 防脏回写守卫：核对窗口活跃状态、页面存活、扩展连接以及 `tab` / `frame` / `documentEpoch` / `url` 是否全部与发起时一致。
   * 注意：同一文档下扩展中继重连会发送新的 `hello` 对象引用，因此按值比较四元组而非对象引用相等。
   */
  function verifyPage() {
    if (!isActive() || page.wc.isDestroyed())
      throw new VerificationError('页面已变化，请在当前页面重新发送。')
    const current = page.main
    if (!route || !current) throw new VerificationError('网页与扩展的连接已断开，请刷新后再试。')
    // 扩展中继重连时会为同一个文档重新上报 hello，只要 tab/frame/documentEpoch 与 URL 一致即视为同一文档。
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
  // 若用户正在编辑已采集的悬浮面板草稿，先向扩展复核该悬浮现场证据。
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
  // 仅针对已核验的悬浮面板做微调且没有额外参考时，直接使用面板展开瞬间冻结的候选集与视口截图，无需重扫页面。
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
      // 若已持有悬浮参考展开瞬间的视口截图，则复用该图避免重复截屏。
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
    // 模型调用失败后，在满足严格条件时展示基于当前页的本地候选行，绝不静默修改草稿。
    const fallback = trace.failure && localRowChoices(input, index.elements, trace.failure)
    if (!fallback) throw error
    return fallback
  })
  // 模型等待耗时长，返回后必须立刻再次核对页面与文档代次，防止跨页脏回写。
  verifyPage()
  const { groups, ...advice } = clarifyRows(input, index.elements, answer)
  if (advice.status !== 'found') return { ...advice, picks: [], unresolved: [] }
  // 严格校验模型返回的全部元素 ID：必须非空、真实存在于本轮发送的索引中，且不得跨组或组内重复消费同一 ID。
  const available = new Set(index.elements.map((e) => e.id))
  if (
    !groups.length ||
    groups.some((g) => !g.ids.length || g.ids.some((key) => !available.delete(key)))
  )
    throw new VerificationError('AI 返回了缺失或重复的目标，请重新描述或点选。')
  // 单目标模式或仅悬浮面板微调时禁止本轮混入多个独立目标，退回澄清让用户逐项确认。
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
  // 若本轮依赖悬浮参考，在真正落盘解析前再做一次现场复核，防止等待模型期间触发器失效。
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
  // 当大模型返回结构化策略（位置 / 前 N / 全部同类 / 条件筛选 / 扩整卡）时，
  // 即使当前草稿仍处于待确认态（verifiedLayerId 为空），也要把用户刚点选的 selectedLayerId 作为锚点传给扩展。
  const anchorLayer =
    verifiedLayer ??
    (advice.strategy && input.singleTarget && input.selectedLayerId
      ? id(input.selectedLayerId)
      : undefined)
  // 将模型选出的元素 ID 与可选结构化策略交回扩展端做真实 DOM 指纹解析与命中核验。
  const resolved = await page
    .command('capture.resolve', {
      groups,
      intent: input.intent,
      ...(anchorLayer && { selectedLayerId: anchorLayer }),
      ...(referenceLayerId && { referenceId: referenceLayerId }),
      ...(advice.strategy && { strategy: advice.strategy }),
    })
    .catch((error) => {
      if (referenceLayerId && error instanceof Error && error.message === 'STALE_REFERENCE') return
      throw error
    })
  verifyPage()
  if (!resolved) return missingReference()
  const fragmented = advice.strategy
    ? undefined
    : fragmentedRegion(index, groups, resolved.picks.length)
  return { ...advice, ...resolved, ...(fragmented && { fragmented }) }
}

/**
 * 检测单一请求分组是否被解析成了同一父容器下的多个不同角色零碎控件（例如按钮 + 链接），
 * 以便通知前端/模型重新考虑是否应整体选中公共区域，而不是静默用父节点替换子节点。
 *
 * @param index 本轮页面索引。
 * @param groups 模型建议的目标分组列表。
 * @param count 扩展实际解析出的目标数量。
 * @returns 满足碎片化区域条件时返回该分组名称；否则返回 `undefined`。
 */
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
  // 收集每个子控件的所有祖先集合，检查它们是否共享至少一个公共上级区域节点。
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
