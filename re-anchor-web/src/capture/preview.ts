import type { Evidence, FP, Mask, Snapshot } from '../contracts'
import { invoke } from '../bridge'
import { canPublish, recheckEvidence } from './evidence'

export function reason(report: Evidence) {
  if (report.reasonCode === 'LAYOUT_CHANGED')
    return '卡片数量或排列已变化。请等页面加载完，或按当前布局重新描述目标。'
  if (report.reasonCode === 'INVALID_SELECTOR') return '选择器无效，请检查 CSS 或换一个候选。'
  if (report.conflicts?.length || report.reasonCode?.includes('AMBIGUOUS'))
    return '有多个相似目标，请选择其他候选或向 AI 说明要屏蔽哪一项。'
  if (report.missingUnits?.length)
    return '有 ' + report.missingUnits.length + ' 个区域没有匹配。请检查行内条件。'
  if (report.reasonCode === 'AUTH_EXPIRED') return '请先登录目标网页。'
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
