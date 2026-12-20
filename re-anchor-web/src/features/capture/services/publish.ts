/**
 * 本文件职责：编排采集目标发布提交流程——串联页面未切换检查、前置快照双检（verification.ts）与原子批量落库请求（POST /captures）。
 * 在界面/业务链路中的位置：位于 src/features/capture/services/，由 Capture 会话在「直接保存」或「清单批量保存」时调用。
 */

import { api } from '../../../lib/bridge'
import type { CaptureBatch, Policy, Rule, Snapshot, Target } from '../../../lib/contracts'
import { routePayload, toTarget, type Board } from '../model/board'
import { verifiedSelectionSnapshots, type Check } from './verification'

export { TargetVerificationError } from './verification'

/** 后端原子保存成功后返回的最终策略、规则与已持久化目标实体集合。 */
export type Saved = { policy: Policy; rule: Rule; targets: Target[] }

/**
 * 发布并保存当前选中或直接编辑的采集目标集合。
 * 在采集快照前后均检查 `isCurrent()`，防止用户在异步核验期间跳转页面导致把旧页面草稿误提交。
 *
 * @param envId 当前工作区环境 ID
 * @param url 当前页面完整网址
 * @param board 包含路由与目标列表的待提交画板
 * @param isCurrent 检查页面文档及组件会话是否仍然有效的守卫回调
 * @param shown 直接保存时透传的当前高亮核验结果（清单批量保存时不传）
 */
export async function publishSelection(
  envId: string,
  url: string,
  board: Board,
  isCurrent: () => boolean,
  shown?: Check,
  tabId?: string,
  activation?: number,
) {
  if (!isCurrent()) throw Error('页面已切换，本次草稿未提交。')
  const snapshots = await verifiedSelectionSnapshots(
    board.targets,
    url,
    shown,
    tabId,
    isCurrent,
    activation,
  )
  return submit(envId, url, board, snapshots, isCurrent, tabId, activation)
}

/** 组装 CaptureBatch 请求载荷并在二次确认页面未切换后调用 POST /captures 原子落库。 */
function submit(
  envId: string,
  url: string,
  board: Board,
  snapshots: Snapshot[],
  isCurrent: () => boolean,
  tabId?: string,
  activation?: number,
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
  return tabId === undefined
    ? api<Saved>('/captures', 'POST', payload)
    : api<Saved>('/captures', 'POST', payload, tabId, activation)
}
