/**
 * 本文件职责：将 AI 定位解析失败码翻译为中文提示，并决策哪些可修复的定位失败允许发起唯一一次自动纠错重试及约束二次结果边界。
 * 在界面/业务链路中的位置：位于 src/features/capture/model/，与 advice.ts、Analyze.tsx 协作完成 AI 选区失败后的自愈闭环。
 */

import type { ConfigResult, Correction, ResolutionIssue } from '../../../lib/contracts'
import type { Proposal } from './advice'

/** 后端/扩展解析失败原因码到面向用户的中文诊断说明映射。 */
const explanations: Record<ResolutionIssue['code'], string> = {
  stale: '页面内容已更新，刚才识别的元素已变化。请等页面稳定后再试。',
  sensitive: '区域中含有受保护的输入控件。请改选不包含该控件的区域。',
  surface: '范围包含整个页面或遮挡层。请缩小到具体的栏目或控件。',
  limit: '需要拆分的目标过多。请分批添加。',
  unverified: '无法确认完整范围。请指定其中的控件，或点选区域内的空白处。',
}

/**
 * 提取 AI 解析结果中首个失败原因对应的中文解释文案。
 *
 * @param result AI 解析结果
 */
export function resolutionMessage(result: ConfigResult) {
  const code = result.issues?.[0]?.code ?? 'unverified'
  return explanations[code] ?? explanations.unverified
}

/** 构造发往后端自动纠错接口的精简 Correction 反馈对象（截断名称并限制分组上限）。 */
function feedback(reason: Correction['reason'], names: string[]): Correction {
  return {
    reason,
    failedGroups: names
      .map((name) => name.trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 32),
  }
}

/**
 * 判断首次 AI 选区解析失败是否值得发起一次自动纠错重试。
 * 故意不对以下场景重试：网址错误、策略字段修改、用户明确点击的候选项（source === 'choice'）、
 * 安全/超限/整页遮挡类主动拒绝，以及已产出有效独立目标的部分追加场景。
 *
 * @param result 首次 AI 解析结果
 * @returns 可重试时返回纠错线索 Correction，否则返回 undefined
 */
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

/**
 * 判断本地实时高亮验证失败是否由 AI 本轮新选中的目标引起，从而决定是否触发一次自动纠错。
 * 同样跳过用户明确点选的候选项或与本轮 AI 新增无关的目标。
 *
 * @param proposal 正在等待本地验证的 AI 临时建议
 * @param failedIndex 验证失败的目标索引
 */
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

/**
 * 对第二次（纠错重试）AI 响应施加严格边界约束：
 * 纠错回合只允许修正新定位到的页面节点，不得擅自篡改首次已通过校验的网址正则、屏蔽方式或操作动作/目标索引；
 * 若仍呈碎片化或修改范围漂移，则直接转为 clarify 追问用户，停止自动重试。
 *
 * @param first 首次 AI 响应（其中 pattern/mask 已通过 inspectAdvice 检查）
 * @param next 二次纠错返回的 AI 响应
 */
export function correctedSelection(first: ConfigResult, next: ConfigResult): ConfigResult {
  if (next.status === 'clarify' || next.status === 'absent') return next
  if (next.fragmented)
    return {
      ...next,
      status: 'clarify',
      reason: '只找到了区域内的几个控件，无法确认整块范围。',
      question: '这一轮要点选整个区域，还是先配置其中一个控件？',
    }
  if (
    next.status !== 'found' ||
    next.action !== first.action ||
    JSON.stringify(next.indices ?? []) !== JSON.stringify(first.indices ?? [])
  ) {
    return {
      ...next,
      status: 'clarify',
      question: '请重新描述当前目标，或直接在网页上重选。',
      reason: '重新识别时修改范围发生了变化。',
    }
  }
  return {
    ...next,
    pattern: first.pattern,
    mask: first.mask,
    reason: '已重新识别，请核对当前页面的高亮范围。',
  }
}
