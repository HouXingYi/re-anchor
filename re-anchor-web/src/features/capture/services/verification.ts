/**
 * 本文件职责：提供采集草稿的实时高亮核验（useVerification / verifyDraftPreview）、悬浮面板展开证据复核（openedEvidence）与批量提交前双检快照采集（verifiedSelectionSnapshots）。
 * 在界面/业务链路中的位置：位于 src/features/capture/services/，是连接 AI/手动草稿、内置网页高亮预览及原子提交（publish.ts）的核心验证中枢。
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { dequal } from 'dequal/lite'
import { fault, stopPreview } from '../../../lib/bridge'
import type { FP, Evidence, Snapshot } from '../../../lib/contracts'
import { useWire } from '../../../shared/hooks/useStudio'
import { toTarget, type Entry } from '../model/board'
import { canPublish, sameEvidence } from '../model/evidence'
import { draftProblem } from '../model/plan'
import { captureSnapshot, reason } from './preview'
import { tabInvoke } from './scope'

/** 扩展侧在实时匹配证据中附带的文档作用域节点引用数组，用于判断同数匹配是否指向同一批 DOM 节点。 */
type LiveEvidence = Evidence & { targets?: unknown[] }

/**
 * 批量或单条调用扩展匹配接口，对当前网页执行实时定位高亮。
 * 单目标走 matcher.preview，多目标走 matcher.previewGroup 并校验返回数量一致。
 */
async function highlight(fingerprints: FP[], tabId?: string, activation?: number) {
  if (!fingerprints.length) return []
  if (fingerprints.length === 1)
    return [
      await tabInvoke<LiveEvidence>(
        tabId,
        'matcher.preview',
        { fingerprint: fingerprints[0] },
        activation,
      ),
    ]
  const { results } = await tabInvoke<{ results: LiveEvidence[] }>(
    tabId,
    'matcher.previewGroup',
    { fingerprints },
    activation,
  )
  if (results.length !== fingerprints.length) throw Error('部分目标没有返回结果，请重新检查。')
  return results
}

/** 一组已通过实时验证的指纹、对应证据及浮层证据 ID 快照。 */
export type Check = {
  fingerprints: FP[]
  reports: LiveEvidence[]
  evidenceIds?: (string | undefined)[]
}

/** verifyDraftPreview 单次核验返回的内部状态结构。 */
type Result = {
  failedIndex?: number
  check?: Check
  problem?: string
  bridgeError?: boolean
  popups?: Record<number, 'open' | 'closed' | 'invalid'>
}

/** 扩展侧保存的悬浮面板展开态认证证据（包含展开时的匹配报告、快照及当前是否仍可见）。 */
type OpenedEvidence = { report: LiveEvidence; snapshot: Snapshot; visible: boolean }

const reopenPopup = '请重新悬停展开面板，并点选要屏蔽的范围。'

/**
 * 向桌面宿主复核悬浮面板在展开瞬间采集到的认证证据（capture.attested）。
 * 要求必须存在 evidenceId、报告满足可发布且唯一命中（count === 1）、快照网址与当前页一致且预期数量匹配。
 *
 * @param fingerprint 悬浮目标指纹
 * @param evidenceId 点选浮层时宿主签发的证据句柄 ID
 * @param url 当前页面完整网址
 */
export async function openedEvidence(
  fingerprint: FP,
  evidenceId: string | undefined,
  url: string,
  tabId?: string,
  activation?: number,
) {
  if (!evidenceId) throw Error(reopenPopup)
  const opened = await tabInvoke<OpenedEvidence>(
    tabId,
    'capture.attested',
    { fingerprint, evidenceId },
    activation,
  )
  if (
    !canPublish(opened?.report) ||
    opened.report.count !== 1 ||
    opened.snapshot?.url !== url ||
    opened.snapshot.expected?.length !== opened.report.count
  ) {
    throw Error(reopenPopup)
  }
  return opened
}

/** 筛选出非悬浮面板（静态 DOM）目标的索引集合。 */
function staticIndices(fingerprints: FP[]) {
  return fingerprints.flatMap((fingerprint, i) => (fingerprint.target?.popup ? [] : [i]))
}

/**
 * 批量或单目标提交前验证失败时抛出的结构化异常，携带失败项索引与明细，
 * 便于采集清单精准定位并高亮标出具体失效的条目。
 */
export class TargetVerificationError extends Error {
  constructor(
    readonly index: number,
    readonly detail: string,
    name?: string,
  ) {
    super(name ? '「' + name + '」 · ' + detail : detail)
  }
}

type FailedTarget = (index: number, detail: string) => never

/** 构造悬浮目标证据失效的核验失败结果。 */
function popupInvalid(index: number, targets: Entry[], error?: unknown): Result {
  return {
    problem: label(targets, index) + (error ? fault(error) : reopenPopup),
    popups: { [index]: 'invalid' },
  }
}

/** 检查核验结果中是否包含已失效（需重新点选）的悬浮目标。 */
const hasInvalidPopup = (result?: Result) => Object.values(result?.popups ?? {}).includes('invalid')

/**
 * 对当前草稿目标数组执行完整的实时预览核验：
 * 1. 先检查所有条目的本地表单草稿合法性（draftProblem）；
 * 2. 对悬浮面板目标逐个校验展开态认证证据（openedEvidence）；
 * 3. 调用扩展执行全量实时高亮（即使浮层当前已收起也要安装观察，便于再次悬停展开时自动唤醒刷新）；
 * 4. 对悬浮目标比对实时命中与展开态认证证据是否为同一批 DOM 节点，防止同数错配。
 *
 * @param targets 待核验的画板目标列表
 * @param url 当前网页网址
 * @param isActive 异步竞态守卫函数，返回 false 时提前中止后续通信
 */
export async function verifyDraftPreview(
  targets: Entry[],
  url: string,
  isActive: () => boolean = () => true,
  tabId?: string,
  activation?: number,
): Promise<Result | undefined> {
  try {
    if (!isActive()) return
    const invalid = targets.findIndex((entry) => draftProblem(entry.fields))
    if (invalid >= 0)
      return { problem: label(targets, invalid) + draftProblem(targets[invalid].fields) }

    const fingerprints = targets.map((entry) => toTarget(entry).fingerprint)
    const evidenceIds = targets.map((entry) => entry.pick.evidenceId)
    const popups: NonNullable<Result['popups']> = {}
    const proofs: Record<number, OpenedEvidence> = {}
    for (const [index, fingerprint] of fingerprints.entries()) {
      if (!fingerprint.target?.popup) continue
      if (!isActive()) return
      try {
        proofs[index] = await openedEvidence(
          fingerprint,
          evidenceIds[index],
          url,
          tabId,
          activation,
        )
      } catch (error) {
        return popupInvalid(index, targets, error)
      }
    }
    if (!isActive()) return
    // 即便悬浮面板此刻已收起，也需要向扩展下发预览以挂接观察器，从而在用户重新展开时即时响应
    const reports = await highlight(fingerprints, tabId, activation)
    if (!isActive()) return
    for (const [index, fingerprint] of fingerprints.entries()) {
      let proof = proofs[index]
      if (!proof) continue
      const live = reports[index]
      if (live.reasonCode === 'POPUP_CLOSED') {
        popups[index] = 'closed'
      } else {
        if (!canPublish(live) || live.count !== 1) return popupInvalid(index, targets)
        const sameTarget = (checked: OpenedEvidence) =>
          checked.report.documentEpoch === live.documentEpoch &&
          dequal(checked.report.targets, live.targets)
        // 若初次读取证据时浮层尚未展开，或实时节点与原证据不同，则二次查询认证证据确认是否已重新打开同一对象
        if (!proof.visible || !sameTarget(proof)) {
          if (!isActive()) return
          try {
            proof = await openedEvidence(fingerprint, evidenceIds[index], url, tabId, activation)
          } catch (error) {
            return popupInvalid(index, targets, error)
          }
          if (proof.visible && !sameTarget(proof)) return popupInvalid(index, targets)
        }
        popups[index] = proof.visible ? 'open' : 'closed'
      }
      // 无论浮层此刻是否收起，后续保存都以展开瞬间的认证报告为准
      reports[index] = proof.report
    }
    const failed = reports.findIndex((report) => !canPublish(report))
    const failedReport = failed >= 0 ? reports[failed] : undefined
    const failedIsCssZero =
      failed >= 0 &&
      fingerprints[failed].schemaVersion === 2 &&
      failedReport?.reasonCode === 'ZERO_MATCH'
    if (!isActive()) return
    return {
      check: { fingerprints, reports, evidenceIds },
      popups,
      failedIndex:
        failed >= 0 &&
        !['AUTH_EXPIRED', 'INVALID_SELECTOR'].includes(failedReport?.reasonCode ?? '')
          ? failed
          : undefined,
      problem:
        failed < 0
          ? ''
          : label(targets, failed) +
            (failedIsCssZero
              ? '当前页暂未命中（若是悬停浮层请移回展开确认，或让 AI 调整选择器）。'
              : reason(failedReport!)),
    }
  } catch (error) {
    if (!isActive()) return
    return { problem: fault(error), bridgeError: true }
  }
}

/** 单次核验会话句柄，用于跨异步边界识别所属 token、是否为纯浮层会话以及串行刷新调度。 */
type VerificationSession = {
  token: object
  popupOnly: boolean
  refresh: () => void
  result?: Result
  masked?: boolean
}

type MaskIntent = { targets: Entry[]; url: string; version: number; index: number }

/**
 * 驱动采集草稿在当前网页上自动防抖验证、监听 DOM 变更重验与切换「预览屏蔽」效果的自定义 Hook。
 *
 * 状态流转与竞态防护：
 * - 每次 `targets` / `url` / `paused` / `version` 变化都会生成全新对象引用 `token`；
 * - 延迟 150ms 后在会话内部串行循环执行 `verifyDraftPreview`（若校验期间又收到 stale 通知则合并为下一轮重跑，不并发请求）；
 * - 仅当 `state.token === token` 时才视为当前有效结果，避免切目标或输入中闪现旧检查结果；
 * - 组件卸载或依赖变更时立即设置 `cancelled = true` 并调用 `stopPreview()` 清理页面高亮与遮罩。
 *
 * @param targets 当前需要实时核验的目标数组（AI 提案阶段传入提案目标，否则传入正式草稿目标）
 * @param url 当前网页网址
 * @param paused 是否暂停预览（如页面加载中、点选中或隐藏面板时）
 */
export function useVerification(
  targets: Entry[],
  url: string,
  paused: boolean,
  tabId?: string,
  suspended = false,
  activation?: number,
) {
  const [version, refresh] = useState(0)
  const [maskToken, showMask] = useState<object>()
  const [state, set] = useState<{ token: object; result: Result }>()
  const token = useMemo(
    () => ({ targets, url, paused, version, activation }),
    [targets, url, paused, version, activation],
  )
  const active = useRef<VerificationSession>()
  const latestToken = useRef(token)
  const maskIntent = useRef<MaskIntent>()
  const result = token === state?.token ? state.result : undefined
  const masked = maskToken === token && !hasInvalidPopup(result)
  const retry = () => refresh((n) => n + 1)

  // 后台标签清除实际遮罩但保留用户的预览意图，回切并重新核验后再恢复。
  // 草稿、文档或普通面板切换发生变化时，仍按原来规则作废遮罩。
  useLayoutEffect(() => {
    latestToken.current = token
    const intent = maskIntent.current
    if (
      intent &&
      (intent.targets !== targets ||
        intent.url !== url ||
        intent.version !== version ||
        (paused && !suspended))
    )
      maskIntent.current = undefined
  }, [token, targets, url, version, paused, suspended])

  // 监听扩展推送的页面变化事件：纯浮层会话在原 token 内原地刷新以保持已开启的屏蔽预览，普通目标则递增版本号重跑
  useWire('matcher.stale', () => {
    const session = active.current
    if (session?.token !== token || paused) return
    if (session.popupOnly) session.refresh()
    else retry()
  })

  useEffect(() => {
    if (!targets.length || paused) return
    let cancelled = false
    let running = false
    let requested = false
    const session: VerificationSession = {
      token,
      popupOnly: targets.every((entry) => !!toTarget(entry).fingerprint.target?.popup),
      refresh() {
        if (cancelled || hasInvalidPopup(session.result)) return
        requested = true
        if (!running) void check()
      },
    }
    const isActive = () => !cancelled && latestToken.current === token
    // 串行重验循环：避免高频 DOM 变更并发发出多个 preview RPC 导致返回乱序
    async function check() {
      running = true
      while (requested && isActive()) {
        requested = false
        const next = await verifyDraftPreview(targets, url, isActive, tabId, activation)
        if (!isActive() || !next) break
        const invalid = hasInvalidPopup(next)
        // 若本轮耗时期间又有新的刷新请求到来（且当前未发生浮层硬失效），直接丢弃中间态继续跑最新一轮
        if (requested && !invalid) continue
        session.result = next
        const intent = maskIntent.current
        if (next.check && !next.problem && intent && !session.masked) {
          try {
            await tabInvoke(
              tabId,
              'matcher.block',
              {
                enabled: true,
                fingerprint: next.check.fingerprints[intent.index],
                mode: targets[intent.index].mask,
              },
              activation,
            )
            if (!isActive()) break
            if (maskIntent.current === intent) {
              session.masked = true
              showMask(token)
            }
          } catch {
            if (!isActive()) break
            maskIntent.current = undefined
            showMask(undefined)
          }
        }
        set({ token, result: next })
        if (invalid || (session.popupOnly && next.bridgeError)) {
          maskIntent.current = undefined
          session.masked = false
          showMask(undefined)
          await stopPreview(tabId, activation)
          if (invalid) break
        }
      }
      running = false
    }
    active.current = session
    const timer = setTimeout(session.refresh, 150)
    return () => {
      cancelled = true
      if (active.current === session) active.current = undefined
      clearTimeout(timer)
      void stopPreview(tabId, activation)
    }
  }, [token, paused, targets, url, tabId, activation])

  const valid = result?.check && !result.problem ? result.check : undefined
  const count = valid?.reports.reduce((sum, t) => sum + t.count, 0)

  /** 在「高亮预览」与「实际屏蔽效果预览（遮罩/模糊/透明）」之间切换。 */
  async function toggle(index: number) {
    const session = active.current
    if (
      paused ||
      !valid ||
      session?.token !== token ||
      latestToken.current !== token ||
      valid !== session.result?.check
    )
      return
    if (masked) {
      maskIntent.current = undefined
      session.masked = false
      if (session.popupOnly) {
        await tabInvoke(tabId, 'matcher.block', { enabled: false }, activation)
        if (active.current === session && latestToken.current === token) showMask(undefined)
      } else retry()
      return
    }
    await tabInvoke(
      tabId,
      'matcher.block',
      {
        enabled: true,
        fingerprint: valid.fingerprints[index],
        mode: targets[index].mask,
      },
      activation,
    )
    if (
      active.current === session &&
      latestToken.current === token &&
      session.result?.check &&
      !session.result.problem
    ) {
      maskIntent.current = { targets, url, version, index }
      session.masked = true
      showMask(token)
    }
  }
  return {
    valid,
    problem: result?.problem,
    failedIndex: result?.failedIndex,
    diagnosis: result?.bridgeError ? '页面无法完成匹配验证。' : result?.problem,
    checking: !result,
    popups: result?.popups,
    masked,
    toggle,
    retry,
    count,
  }
}

/** 多目标校验出错时附加序号前缀，单目标则保持精简。 */
const label = (targets: Entry[], i: number) =>
  targets.length > 1 ? '第 ' + (i + 1) + ' 个目标 · ' : ''

const changed = '页面内容已变化。请检查更新后的高亮，再确认保存。'

/**
 * 对所有静态 DOM 目标重新发起整组高亮查询，并逐项断言文档版本、证据内容及命中节点列表未发生变化。
 */
function ensureCurrent(isCurrent: () => boolean) {
  if (!isCurrent()) throw Error('页面已切换，本次草稿未提交。')
}

async function assertSameMatches(
  check: Check,
  fail: FailedTarget,
  tabId: string | undefined,
  isCurrent: () => boolean,
  activation?: number,
) {
  ensureCurrent(isCurrent)
  const indices = staticIndices(check.fingerprints)
  const current = await highlight(
    indices.map((i) => check.fingerprints[i]),
    tabId,
    activation,
  )
  ensureCurrent(isCurrent)
  current.forEach((report, order) => {
    const i = indices[order]
    const before = check.reports[i]
    if (
      !canPublish(report) ||
      !sameEvidence(report, before) ||
      !dequal(report.targets, before.targets)
    )
      fail(i, changed)
  })
}

/**
 * 依次采集静态目标实时快照与悬浮目标展开态认证快照，并在全部采集完成后再次执行整组命中复核，
 * 确保采集耗时期间页面未发生 DOM 漂移或同数节点替换。
 */
async function checkedSnapshots(
  check: Check,
  url: string,
  fail: FailedTarget,
  tabId: string | undefined,
  isCurrent: () => boolean,
  activation?: number,
) {
  const snapshots: Snapshot[] = []
  for (const [i, fingerprint] of check.fingerprints.entries()) {
    if (fingerprint.target?.popup) continue
    ensureCurrent(isCurrent)
    let snapshot: Snapshot
    try {
      snapshot = await captureSnapshot(fingerprint, tabId, activation)
    } catch (error) {
      fail(i, fault(error))
    }
    ensureCurrent(isCurrent)
    if (snapshot.url !== url || snapshot.expected?.length !== check.reports[i].count)
      fail(i, '快照与高亮结果不一致。请检查页面是否已变化。')
    snapshots[i] = snapshot
  }
  // 悬浮面板快照取自展开瞬间由扩展签发的认证现场，收起状态无需重新触发实时高亮
  for (const [i, fingerprint] of check.fingerprints.entries()) {
    if (!fingerprint.target?.popup) continue
    ensureCurrent(isCurrent)
    try {
      snapshots[i] = (
        await openedEvidence(fingerprint, check.evidenceIds?.[i], url, tabId, activation)
      ).snapshot
    } catch (error) {
      fail(i, fault(error))
    }
  }
  await assertSameMatches(check, fail, tabId, isCurrent, activation)
  return snapshots
}

/**
 * 提交保存前对选中的目标集合执行严格前置复核并采集对应快照数组。
 * - 直接保存（传入 `shown`）时：先关闭屏蔽试看，强制校验当前命中与用户刚才确认的高亮完全一致后再采快照；
 * - 采集清单批量保存（未传 `shown`）时：因期间多轮采集可能已改变预览，重新整组核验静态目标与浮层证据后按清单顺序产出快照。
 *
 * @param targets 本次待提交的 1~32 个目标条目
 * @param url 当前页面完整网址
 * @param shown 直接保存时传入的当前高亮核验快照
 * @returns 与 targets 一一对应的已核验 Snapshot 数组
 */
export async function verifiedSelectionSnapshots(
  targets: Entry[],
  url: string,
  shown?: Check,
  tabId?: string,
  isCurrent: () => boolean = () => true,
  activation?: number,
) {
  if (!targets.length || targets.length > 32) throw Error('请选择 1 到 32 个目标再保存。')
  const fail: FailedTarget = (i, detail) => {
    throw new TargetVerificationError(i, detail, targets[i].name.trim() || '目标 ' + (i + 1))
  }
  const fingerprints = targets.map((entry, i) => {
    const problem = draftProblem(entry.fields)
    if (problem) fail(i, problem)
    return toTarget(entry).fingerprint
  })
  // 采集快照前必须先关闭预览遮罩，防止把工作台自身注入的遮罩层拍进快照
  ensureCurrent(isCurrent)
  await tabInvoke(tabId, 'matcher.block', { enabled: false }, activation)
  ensureCurrent(isCurrent)
  if (shown) {
    if (!dequal(shown.fingerprints, fingerprints)) fail(0, changed)
    await assertSameMatches(shown, fail, tabId, isCurrent, activation)
    return checkedSnapshots(shown, url, fail, tabId, isCurrent, activation)
  }
  const indices = staticIndices(fingerprints)
  const current = await highlight(
    indices.map((i) => fingerprints[i]),
    tabId,
    activation,
  )
  ensureCurrent(isCurrent)
  const reports: LiveEvidence[] = []
  current.forEach((report, order) => {
    const index = indices[order]
    if (!canPublish(report)) fail(index, reason(report))
    reports[index] = report
  })
  return checkedSnapshots(
    { fingerprints, reports, evidenceIds: targets.map((entry) => entry.pick.evidenceId) },
    url,
    fail,
    tabId,
    isCurrent,
    activation,
  )
}
