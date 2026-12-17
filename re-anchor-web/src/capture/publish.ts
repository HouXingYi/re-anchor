import { api } from '../bridge'
import type { CaptureBatch, Policy, Rule, Snapshot, Target } from '../contracts'
import { routePayload, toTarget, type Board } from './board'
import { verifiedSelectionSnapshots, type Check } from './verification'

export { TargetVerificationError } from './verification'

export type Saved = { policy: Policy; rule: Rule; targets: Target[] }

export async function publishSelection(
  envId: string,
  url: string,
  board: Board,
  isCurrent: () => boolean,
  shown?: Check,
) {
  if (!isCurrent()) throw Error('页面已切换，本次草稿未提交。')
  const snapshots = await verifiedSelectionSnapshots(board.targets, url, shown)
  return submit(envId, url, board, snapshots, isCurrent)
}

function submit(
  envId: string,
  url: string,
  board: Board,
  snapshots: Snapshot[],
  isCurrent: () => boolean,
) {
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
