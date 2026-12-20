/**
 * 本文件职责：封装与桌面扩展通信的页面预览/屏蔽试看/快照采集底层原语，并将匹配失败码转换为面向用户的中文原因提示。
 * 在界面/业务链路中的位置：位于 src/features/capture/services/，被 verification.ts 实时核验与保存前快照核对流程直接调用。
 */

import type { Evidence, FP, Mask, Snapshot } from '../../../lib/contracts'
import { tabInvoke } from './scope'
import { canPublish, recheckEvidence } from '../model/evidence'

/**
 * 将扩展返回的失败 Evidence 中的 reasonCode 与 conflicts 原因码聚合，按优先级映射为可操作的中文诊断提示。
 *
 * @param report 扩展侧返回的未通过匹配证据
 */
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

/**
 * 清理旧高亮并对单条指纹发起一次即时高亮预览，未满足可发布标准时抛出诊断错误。
 *
 * @param fingerprint 待预览元素指纹
 */
export async function preview(fingerprint: FP, tabId?: string, activation?: number) {
  await tabInvoke(tabId, 'matcher.clear', undefined, activation)
  const evidence = await tabInvoke<Evidence>(tabId, 'matcher.preview', { fingerprint }, activation)
  if (!canPublish(evidence)) throw Error(reason(evidence))
  return evidence
}

/**
 * 在当前页面临时开启或关闭屏蔽效果试看；关闭试看时自动恢复普通高亮预览。
 *
 * @param fingerprint 目标元素指纹
 * @param mode 屏蔽方式（overlay / blur / transparent）
 * @param enabled true 开启屏蔽预览，false 退出屏蔽预览
 */
export async function tryMask(
  fingerprint: FP,
  mode: Mask,
  enabled: boolean,
  tabId?: string,
  activation?: number,
) {
  if (!enabled) return preview(fingerprint, tabId, activation)
  await tabInvoke(tabId, 'matcher.block', { fingerprint, enabled, mode }, activation)
}

/** 触发桌面扩展采集当前目标的冻结 DOM 与视口/裁剪图快照。 */
export const captureSnapshot = (fingerprint: FP, tabId?: string, activation?: number) =>
  tabInvoke<Snapshot>(tabId, 'capture.snapshot', { fingerprint }, activation)

/**
 * 执行单目标的「先关闭遮罩 -> 复核证据一致性 -> 采集快照 -> 校验数量与网址」安全快照流程。
 *
 * @param fingerprint 目标元素指纹
 * @param proof 先前确认过的预览证据
 * @param url 期望所在的当前网址
 */
export async function confirmedSnapshot(
  fingerprint: FP,
  proof: Evidence,
  url: string,
  tabId?: string,
  activation?: number,
) {
  await tabInvoke(tabId, 'matcher.block', { enabled: false }, activation)
  if (!(await recheckEvidence(fingerprint, proof, tabId, activation)))
    throw Error('目标已变化，请重新高亮预览。')
  const snapshot = await captureSnapshot(fingerprint, tabId, activation)
  if (!snapshot.expected?.length || snapshot.expected.length !== proof.count)
    throw Error('快照与高亮数量不一致，请重新预览。')
  if (snapshot.url !== url) throw Error('当前网址与点选时不同。请回到目标网页重新预览。')
  return snapshot
}
