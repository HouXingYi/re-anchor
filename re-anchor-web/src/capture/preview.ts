import type { Evidence, FP, Mask, Snapshot } from '../contracts'
import { invoke } from '../bridge'
import { canPublish, recheckEvidence } from './evidence'

export function reason(report: Evidence) {
  const codes = new Set<unknown>([report.reasonCode])
  for (const conflict of report.conflicts ?? []) {
    if (conflict && typeof conflict === 'object' && 'reasonCode' in conflict)
      codes.add(conflict.reasonCode)
  }
  if (codes.has('LAYOUT_CHANGED'))
    return '卡片数量或排列已变化。请等页面加载完，或按当前布局重新描述目标。'
  if (codes.has('AUTH_EXPIRED')) return '请先登录目标网页。'
  if (codes.has('INVALID_SELECTOR')) return '选择器无效，请检查 CSS 或换一个候选。'
  if (codes.has('POPUP_CLOSED')) return '请悬停展开面板，再重新检查。'
  if (codes.has('POPUP_UNSAFE')) return '此浮层无法安全采集，请选择网页中的独立控件。'
  if (codes.has('POPUP_ANCHOR_CHANGED') || codes.has('POPUP_AMBIGUOUS'))
    return '面板或触发按钮已变化，请展开面板后重新点选。'
  if (codes.has('AMBIGUOUS_ROOT')) return '目标所在的页面区域无法唯一定位，请重新点选。'
  if (codes.has('AMBIGUOUS_REGION')) return '有多个相似的页面区域，请缩小范围或重新点选。'
  if (codes.has('AMBIGUOUS')) return '有多个相似目标，请选择其他候选或向 AI 说明要屏蔽哪一项。'
  if (
    ['INSUFFICIENT_EVIDENCE', 'IDENTITY_UNPROVEN', 'COVERAGE_UNPROVEN', 'BUDGET_EXCEEDED'].some(
      (code) => codes.has(code),
    )
  )
    return '当前证据不足，无法确认匹配范围。请缩小范围或重新点选。'
  if (report.missingUnits?.length)
    return '有 ' + report.missingUnits.length + ' 个区域没有匹配。请检查行内条件。'
  if (
    ['NOT_READY', 'REGION_PENDING', 'REGION_HIDDEN', 'ROOT_UNAVAILABLE'].some((code) =>
      codes.has(code),
    )
  )
    return '目标区域暂未就绪。请确认区域已显示，再重新检查。'
  return '没有找到符合条件的目标。请确认目标已显示，再调整匹配范围或 CSS。'
}
export async function preview(fingerprint: FP) {
  await invoke('matcher.clear')
  const evidence = await invoke<Evidence>('matcher.preview', { fingerprint })
  if (!canPublish(evidence)) throw Error(reason(evidence))
  return evidence
}
export async function tryMask(fingerprint: FP, mode: Mask, enabled: boolean) {
  if (!enabled) return preview(fingerprint)
  await invoke('matcher.block', { fingerprint, enabled, mode })
}
export const captureSnapshot = (fingerprint: FP) =>
  invoke<Snapshot>('capture.snapshot', { fingerprint })
export async function confirmedSnapshot(fingerprint: FP, proof: Evidence, url: string) {
  await invoke('matcher.block', { enabled: false })
  if (!(await recheckEvidence(fingerprint, proof))) throw Error('目标已变化，请重新高亮预览。')
  const snapshot = await captureSnapshot(fingerprint)
  if (!snapshot.expected?.length || snapshot.expected.length !== proof.count)
    throw Error('快照与高亮数量不一致，请重新预览。')
  if (snapshot.url !== url) throw Error('当前网址与点选时不同。请回到目标网页重新预览。')
  return snapshot
}
