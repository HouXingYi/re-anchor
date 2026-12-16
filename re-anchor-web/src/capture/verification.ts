import { useEffect, useMemo, useState } from 'react'
import { invoke, fault, stopPreview } from '../bridge'
import type { FP, Evidence, Snapshot } from '../contracts'
import { useWire } from '../shared/hooks'
import { toTarget, type Entry } from './board'
import { canPublish, sameEvidence } from './evidence'
import { draftProblem } from './plan'
import { captureSnapshot, reason } from './preview'

async function highlight(fingerprints: FP[]) {
  if (fingerprints.length === 1)
    return [await invoke<Evidence>('matcher.preview', { fingerprint: fingerprints[0] })]
  const { results } = await invoke<{ results: Evidence[] }>('matcher.previewGroup', {
    fingerprints,
  })
  if (results.length !== fingerprints.length) throw Error('部分目标没有返回结果，请重新检查。')
  return results
}

type Check = { fingerprints: FP[]; reports: Evidence[] }
type Result = { failedIndex?: number; check?: Check; problem?: string; bridgeError?: boolean }

export function useVerification(targets: Entry[], paused: boolean) {
  const [version, refresh] = useState(0)
  const [masked, showMask] = useState(false)
  const [state, set] = useState<{ token: object; result: Result }>()
  const token = useMemo(() => ({ targets, paused, version }), [targets, paused, version])
  const retry = () => refresh((n) => n + 1)
  useWire('matcher.stale', () => {
    if (!paused && targets.length) retry()
  })

  useEffect(() => {
    let cancelled = false
    showMask(false)
    if (!targets.length || paused) return
    const done = (result: Result) => {
      if (!cancelled) set({ token, result })
    }
    const timer = setTimeout(async () => {
      try {
        const invalid = targets.findIndex((t) => draftProblem(t.fields))
        if (invalid >= 0) {
          done({ problem: label(targets, invalid) + draftProblem(targets[invalid].fields) })
          return
        }
        const fingerprints = targets.map((t) => toTarget(t).fingerprint)
        const reports = await highlight(fingerprints)
        const failed = reports.findIndex((r) => !canPublish(r))
        done({
          check: { fingerprints, reports },
          failedIndex:
            failed >= 0 &&
            !['AUTH_EXPIRED', 'INVALID_SELECTOR'].includes(reports[failed].reasonCode ?? '')
              ? failed
              : undefined,
          problem: failed < 0 ? '' : label(targets, failed) + reason(reports[failed]),
        })
      } catch (error) {
        done({ problem: fault(error), bridgeError: true })
      }
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(timer)
      void stopPreview()
    }
  }, [token, paused, targets])

  const result = token === state?.token ? state.result : undefined
  const valid = result?.check && !result.problem ? result.check : undefined
  const count = valid?.reports.reduce((sum, t) => sum + t.count, 0)
  async function toggle(index: number) {
    if (!valid) return
    if (masked) {
      retry()
      return
    }
    await invoke('matcher.block', {
      enabled: true,
      fingerprint: valid.fingerprints[index],
      mode: targets[index].mask,
    })
    showMask(true)
  }
  return {
    valid,
    problem: result?.problem,
    failedIndex: result?.failedIndex,
    diagnosis: result?.bridgeError ? '页面无法完成匹配验证。' : result?.problem,
    checking: !result,
    masked,
    toggle,
    retry,
    count,
  }
}

const label = (targets: Entry[], i: number) =>
  targets.length > 1 ? '第 ' + (i + 1) + ' 个目标 · ' : ''
// A navigation or DOM mutation during the batch invalidates the whole operation.
// Compare live evidence on both sides of snapshot collection before submitting.
export async function verifiedSnapshots(check: Check, url: string, onlyIndex?: number) {
  const { fingerprints, reports } = check
  async function verify() {
    const current = await highlight(fingerprints)
    if (current.some((report, i) => !canPublish(report) || !sameEvidence(report, reports[i])))
      throw Error('页面内容已变化。请检查更新后的高亮，再确认保存。')
  }
  await invoke('matcher.block', { enabled: false })
  await verify()
  const snapshots: Snapshot[] = []
  for (const [i, fp] of fingerprints.entries()) {
    if (onlyIndex !== undefined && i !== onlyIndex) continue
    const snapshot = await captureSnapshot(fp)
    if (snapshot.url !== url || snapshot.expected?.length !== reports[i].count)
      throw Error('快照与高亮结果不一致。请检查页面是否已变化。')
    snapshots.push(snapshot)
  }
  await verify()
  return snapshots
}
