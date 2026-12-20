/**
 * 本文件职责：定义元素匹配证据的可发布门槛判断（canPublish）、跨时间点一致性比对（sameEvidence）及提交前实时复核（recheckEvidence）。
 * 在界面/业务链路中的位置：位于 src/features/capture/model/，作为采集高亮验证与最终保存前防止 DOM 漂移的核心门禁。
 */

import { dequal } from 'dequal/lite'
import type { Evidence, FP } from '../../../lib/contracts'
import { tabInvoke } from '../services/scope'

/**
 * 判断一条扩展侧返回的实时匹配证据是否达到可保存标准。
 * 必须同时满足：决策为 matched、命中数大于 0、无遗漏单元（missingUnits）且无冲突项（conflicts）。
 *
 * @param evidence 扩展侧返回的匹配报告
 */
export function canPublish(evidence?: Evidence) {
  return (
    evidence?.decision === 'matched' &&
    evidence.count > 0 &&
    !evidence.missingUnits?.length &&
    !evidence.conflicts?.length
  )
}

/**
 * 校验两次匹配证据是否对应完全一致的页面文档、上下文版本与命中对象身份。
 *
 * @param a 首次高亮或前置检查得到的证据
 * @param b 再次实时查询得到的最新证据
 */
export function sameEvidence(a: Evidence, b: Evidence) {
  return (
    a.documentEpoch === b.documentEpoch &&
    a.contextRevision === b.contextRevision &&
    a.count === b.count &&
    a.decision === b.decision &&
    dequal(a.items, b.items)
  )
}

/**
 * 在最终确认提交前重新触发一次实时匹配查询，并与此前展示给用户的证据做强一致比对。
 * 即使期间尚未收到扩展推送的失效通知，也能捕获页面 DOM 静默变更。
 *
 * @param fingerprint 待核验的元素指纹
 * @param previous 先前预览阶段得到的基准证据
 * @returns 若复核通过且一致则返回最新证据，否则返回 undefined
 */
export async function recheckEvidence(
  fingerprint: FP,
  previous: Evidence,
  tabId?: string,
  activation?: number,
) {
  const current = await tabInvoke<Evidence>(tabId, 'matcher.preview', { fingerprint }, activation)
  return canPublish(current) && sameEvidence(current, previous) ? current : undefined
}
