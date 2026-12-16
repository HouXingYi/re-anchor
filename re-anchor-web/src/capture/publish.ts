import { api, invoke } from '../bridge'
import { saveCase } from '../cases/saveCase'
import type { CaptureBatch, Policy, Rule, Snapshot, Target } from '../contracts'
import { defaultMask } from '../shared/rules'
import { routePayload, toTarget, type Board } from './board'
import { draftProblem } from './plan'
import { verifiedSnapshots } from './verification'

type Check = Parameters<typeof verifiedSnapshots>[0]
export type Saved = { policy: Policy; rule: Rule; targets: Target[] }

export async function publish(
  envId: string,
  url: string,
  board: Board,
  check: Check,
  isCurrent: () => boolean,
) {
  const snapshots = await verifiedSnapshots(check, url)
  const payload: CaptureBatch = {
    ...routePayload(envId, board.route),
    targets: board.targets.map((entry, i) => ({
      ...toTarget(entry),
      url,
      snapshot: snapshots[i],
      id: entry.id,
      revision: entry.revision,
    })),
  }
  if (!isCurrent()) throw Error('页面已切换，本次草稿未提交。')
  return api<Saved>('/captures', 'POST', payload)
}

export async function sample(
  envId: string,
  url: string,
  board: Board,
  check?: Check,
  unresolvedIntent?: string,
) {
  const entry = board.targets[board.active]
  // A failed search or pick has no relationship to an earlier successful entry.
  // For a missed fingerprint, preserve its own frame and shadow root if possible.
  let fingerprint =
    !unresolvedIntent && entry && !draftProblem(entry.fields)
      ? toTarget(entry).fingerprint
      : undefined
  let snapshot: Snapshot
  if (check) {
    snapshot = (await verifiedSnapshots(check, url, board.active))[0]
  } else if (fingerprint) {
    try {
      snapshot = await invoke<Snapshot>('capture.snapshot', { fingerprint })
    } catch {
      // An invalid selector cannot become the fingerprint of a page-only sample.
      fingerprint = undefined
      snapshot = await invoke<Snapshot>('capture.snapshot', {})
    }
  } else {
    snapshot = await invoke<Snapshot>('capture.snapshot', {})
  }
  if (snapshot.url !== url) throw Error('页面已切换，请重新留样。')
  return saveCase(
    {
      envId,
      name: (unresolvedIntent || entry?.name.trim() || '待匹配 · ' + new URL(url).hostname).slice(
        0,
        160,
      ),
      mask: entry?.mask ?? defaultMask,
      snapshot,
      fingerprint,
    },
    !check,
  )
}
