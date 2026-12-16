import type { ConfigResult, Correction, ResolutionIssue } from '../contracts'
import type { Proposal } from './advice'

const explanations: Record<ResolutionIssue['code'], string> = {
  stale: '页面内容已更新，刚才识别的元素已变化。请等页面稳定后再试。',
  sensitive: '区域中含有受保护的输入控件。请改选不包含该控件的区域。',
  surface: '范围包含整个页面或遮挡层。请缩小到具体的栏目或控件。',
  limit: '需要拆分的目标过多。请分批添加。',
  unverified: '无法确认完整范围。请指定其中的控件，或点选区域内的空白处。',
}

export function resolutionMessage(result: ConfigResult) {
  const code = result.issues?.[0]?.code ?? 'unverified'
  return explanations[code] ?? explanations.unverified
}

function feedback(reason: Correction['reason'], names: string[]): Correction {
  return {
    reason,
    failedGroups: names
      .map((name) => name.trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 32),
  }
}

// Do not retry a URL error, a policy edit or a deliberate refusal. A partial
// append already has useful independent targets and keeps its existing UI.
export function selectionFailure(result: ConfigResult): Correction | undefined {
  if (result.status !== 'found' || result.source === 'choice') return
  if (result.issues?.some(({ code }) => ['limit', 'sensitive', 'surface'].includes(code))) return
  if (result.fragmented) return feedback('structure', [result.fragmented])
  if (result.picks.length || !result.unresolved.length) return
  return feedback(
    result.issues?.some((i) => i.code === 'stale') ? 'stale' : 'unverified',
    result.unresolved,
  )
}

export function previewFailure(proposal: Proposal, failedIndex?: number): Correction | undefined {
  if (
    failedIndex == null ||
    proposal.result.status !== 'found' ||
    proposal.result.source === 'choice'
  )
    return
  const target = proposal.next.targets[failedIndex]
  if (!target || !proposal.result.picks.includes(target.pick)) return
  return feedback('incomplete', [target.name])
}

// The second attempt may only change the newly selected nodes. The first
// response already went through the URL checks in inspectAdvice.
export function correctedSelection(first: ConfigResult, next: ConfigResult): ConfigResult {
  if (next.status === 'clarify' || next.status === 'absent') return next
  if (next.fragmented)
    return {
      ...next,
      status: 'clarify',
      reason: '只找到了区域内的几个控件，无法确认整块范围。',
      question: '你要分别屏蔽这些控件，还是手动点选整个区域？',
    }
  if (
    next.status !== 'found' ||
    next.action !== first.action ||
    JSON.stringify(next.indices ?? []) !== JSON.stringify(first.indices ?? [])
  ) {
    return {
      ...next,
      status: 'clarify',
      question: '请确认要新增目标，还是替换当前目标？',
      reason: '重新识别时修改范围发生了变化。',
    }
  }
  return {
    ...next,
    pattern: first.pattern,
    mask: first.mask,
    appearance: first.appearance,
    reason: '已重新识别，请核对当前页面的高亮范围。',
  }
}
