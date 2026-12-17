import { useEffect, useMemo, useRef, useState } from 'react'
import { dequal } from 'dequal/lite'
import { invoke, fault, stopPreview } from '../bridge'
import type { FP, Evidence, Snapshot } from '../contracts'
import { useWire } from '../shared/hooks'
import { toTarget, type Entry } from './board'
import { canPublish, sameEvidence } from './evidence'
import { draftProblem } from './plan'
import { captureSnapshot, reason } from './preview'

// The extension includes document-scoped references for each live match.
type LiveEvidence = Evidence & { targets?: unknown[] }

async function highlight(fingerprints: FP[]) {
  if (!fingerprints.length) return []
  if (fingerprints.length === 1)
    return [await invoke<LiveEvidence>('matcher.preview', { fingerprint: fingerprints[0] })]
  const { results } = await invoke<{ results: LiveEvidence[] }>('matcher.previewGroup', {
    fingerprints,
  })
  if (results.length !== fingerprints.length) throw Error('部分目标没有返回结果，请重新检查。')
  return results
}

export type Check = {
  fingerprints: FP[]
  reports: LiveEvidence[]
  evidenceIds?: (string | undefined)[]
}
type Result = {
  failedIndex?: number
  check?: Check
  problem?: string
  bridgeError?: boolean
  popups?: Record<number, 'open' | 'closed' | 'invalid'>
}
type OpenedEvidence = { report: LiveEvidence; snapshot: Snapshot; visible: boolean }

const reopenPopup = '请重新悬停展开面板，并点选要屏蔽的范围。'

export async function openedEvidence(fingerprint: FP, evidenceId: string | undefined, url: string) {
  if (!evidenceId) throw Error(reopenPopup)
  const opened = await invoke<OpenedEvidence>('capture.attested', { fingerprint, evidenceId })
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

function staticIndices(fingerprints: FP[]) {
  return fingerprints.flatMap((fingerprint, i) => (fingerprint.target.popup ? [] : [i]))
}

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

function popupInvalid(index: number, targets: Entry[], error?: unknown): Result {
  return {
    problem: label(targets, index) + (error ? fault(error) : reopenPopup),
    popups: { [index]: 'invalid' },
  }
}

const hasInvalidPopup = (result?: Result) => Object.values(result?.popups ?? {}).includes('invalid')

export async function verifyDraftPreview(
  targets: Entry[],
  url: string,
  isActive: () => boolean = () => true,
): Promise<Result | undefined> {
  try {
    const invalid = targets.findIndex((entry) => draftProblem(entry.fields))
    if (invalid >= 0)
      return { problem: label(targets, invalid) + draftProblem(targets[invalid].fields) }

    const fingerprints = targets.map((entry) => toTarget(entry).fingerprint)
    const evidenceIds = targets.map((entry) => entry.pick.evidenceId)
    const popups: NonNullable<Result['popups']> = {}
    const proofs: Record<number, OpenedEvidence> = {}
    for (const [index, fingerprint] of fingerprints.entries()) {
      if (!fingerprint.target.popup) continue
      try {
        proofs[index] = await openedEvidence(fingerprint, evidenceIds[index], url)
      } catch (error) {
        return popupInvalid(index, targets, error)
      }
    }
    if (!isActive()) return
    // Even closed floating targets need an observation so reopening wakes this draft.
    const reports = await highlight(fingerprints)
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
        if (!proof.visible || !sameTarget(proof)) {
          if (!isActive()) return
          try {
            proof = await openedEvidence(fingerprint, evidenceIds[index], url)
          } catch (error) {
            return popupInvalid(index, targets, error)
          }
          if (proof.visible && !sameTarget(proof)) return popupInvalid(index, targets)
        }
        popups[index] = proof.visible ? 'open' : 'closed'
      }
      // Save still verifies the original attestation, even when there is no live node to highlight.
      reports[index] = proof.report
    }
    const failed = reports.findIndex((report) => !canPublish(report))
    return {
      check: { fingerprints, reports, evidenceIds },
      popups,
      failedIndex:
        failed >= 0 &&
        !['AUTH_EXPIRED', 'INVALID_SELECTOR'].includes(reports[failed].reasonCode ?? '')
          ? failed
          : undefined,
      problem: failed < 0 ? '' : label(targets, failed) + reason(reports[failed]),
    }
  } catch (error) {
    return { problem: fault(error), bridgeError: true }
  }
}

type VerificationSession = {
  token: object
  popupOnly: boolean
  refresh: () => void
  result?: Result
}

export function useVerification(targets: Entry[], url: string, paused: boolean) {
  const [version, refresh] = useState(0)
  const [maskToken, showMask] = useState<object>()
  const [state, set] = useState<{ token: object; result: Result }>()
  const token = useMemo(() => ({ targets, url, paused, version }), [targets, url, paused, version])
  const active = useRef<VerificationSession>()
  const result = token === state?.token ? state.result : undefined
  const masked = maskToken === token && !hasInvalidPopup(result)
  const retry = () => refresh((n) => n + 1)
  useWire('matcher.stale', () => {
    const session = active.current
    if (session?.token !== token) return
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
      popupOnly: targets.every((entry) => !!toTarget(entry).fingerprint.target.popup),
      refresh() {
        if (cancelled || hasInvalidPopup(session.result)) return
        requested = true
        if (!running) void check()
      },
    }
    async function check() {
      running = true
      while (requested && !cancelled) {
        requested = false
        const next = await verifyDraftPreview(targets, url, () => !cancelled)
        if (cancelled || !next) break
        const invalid = hasInvalidPopup(next)
        if (requested && !invalid) continue
        session.result = next
        set({ token, result: next })
        if (invalid || (session.popupOnly && next.bridgeError)) {
          showMask(undefined)
          await stopPreview()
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
      void stopPreview()
    }
  }, [token, paused, targets, url])

  const valid = result?.check && !result.problem ? result.check : undefined
  const count = valid?.reports.reduce((sum, t) => sum + t.count, 0)
  async function toggle(index: number) {
    const session = active.current
    if (!valid || session?.token !== token || valid !== session.result?.check) return
    if (masked) {
      if (session.popupOnly) {
        await invoke('matcher.block', { enabled: false })
        if (active.current === session) showMask(undefined)
      } else retry()
      return
    }
    await invoke('matcher.block', {
      enabled: true,
      fingerprint: valid.fingerprints[index],
      mode: targets[index].mask,
    })
    if (active.current === session && session.result?.check && !session.result.problem)
      showMask(token)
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

const label = (targets: Entry[], i: number) =>
  targets.length > 1 ? '第 ' + (i + 1) + ' 个目标 · ' : ''

const changed = '页面内容已变化。请检查更新后的高亮，再确认保存。'
async function assertSameMatches(check: Check, fail: FailedTarget) {
  const indices = staticIndices(check.fingerprints)
  const current = await highlight(indices.map((i) => check.fingerprints[i]))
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

async function checkedSnapshots(check: Check, url: string, fail: FailedTarget) {
  const snapshots: Snapshot[] = []
  for (const [i, fingerprint] of check.fingerprints.entries()) {
    if (fingerprint.target.popup) continue
    let snapshot: Snapshot
    try {
      snapshot = await captureSnapshot(fingerprint)
    } catch (error) {
      fail(i, fault(error))
    }
    if (snapshot.url !== url || snapshot.expected?.length !== check.reports[i].count)
      fail(i, '快照与高亮结果不一致。请检查页面是否已变化。')
    snapshots[i] = snapshot
  }
  // Popup evidence comes from the document that captured the open state.
  // A closed popup needs no live preview.
  for (const [i, fingerprint] of check.fingerprints.entries()) {
    if (!fingerprint.target.popup) continue
    try {
      snapshots[i] = (await openedEvidence(fingerprint, check.evidenceIds?.[i], url)).snapshot
    } catch (error) {
      fail(i, fault(error))
    }
  }
  await assertSameMatches(check, fail)
  return snapshots
}

// Direct saves must still match the highlight the user acted on. The collection
// checks its selected rules together after other rounds may have changed the preview.
export async function verifiedSelectionSnapshots(targets: Entry[], url: string, shown?: Check) {
  if (!targets.length || targets.length > 32) throw Error('请选择 1 到 32 个目标再保存。')
  const fail: FailedTarget = (i, detail) => {
    throw new TargetVerificationError(i, detail, targets[i].name.trim() || '目标 ' + (i + 1))
  }
  const fingerprints = targets.map((entry, i) => {
    const problem = draftProblem(entry.fields)
    if (problem) fail(i, problem)
    return toTarget(entry).fingerprint
  })
  await invoke('matcher.block', { enabled: false })
  if (shown) {
    if (!dequal(shown.fingerprints, fingerprints)) fail(0, changed)
    await assertSameMatches(shown, fail)
    return checkedSnapshots(shown, url, fail)
  }
  const indices = staticIndices(fingerprints)
  const current = await highlight(indices.map((i) => fingerprints[i]))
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
  )
}
