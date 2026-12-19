/**
 * 本文件职责：渲染采集面板底部状态与操作区，展示共享规则波及范围选择、实时高亮/屏蔽预览核验结论、重新检查按钮以及「加入清单 / 确认修改」与「直接保存」按钮。
 * 在界面/业务链路中的位置：位于 src/features/capture/components/，固定于 Round 采集面板最底部，作为草稿确认或直接提交的闸门。
 */

import { Button, Select } from 'antd'
import { CircleCheck, CircleAlert, Eye, LoaderCircle, RefreshCw } from 'lucide-react'
import { useStudio } from '../../../shared/hooks/useStudio'
import { masks } from '../../../shared/utils/rules'
import { affected, routeProblem, type Board } from '../model/board'
import { requiresCandidateChoice } from '../model/plan'
import type { useVerification } from '../services/verification'

type Props = {
  board: Board
  url: string
  readOnly: boolean
  error: string
  verification: ReturnType<typeof useVerification>
  apply: (next: Board) => void
  editing: boolean
  sharedChange: boolean
  collectionFull: boolean
  saving: boolean
  confirm: () => void
  saveDirect?: () => void
}

/**
 * 采集面板底部核验状态栏与保存操作区组件。
 *
 * 按钮可用性规则：
 * - 只有当不处于只读态、路由校验无问题且本地实时核验（verification.valid）通过时，`canSave` 才为 true；
 * - 采集清单达到上限（32 项）时禁止继续加入清单，但仍允许直接保存当前目标。
 */
export function Footer({
  board,
  url,
  readOnly,
  error,
  verification,
  apply,
  editing,
  sharedChange,
  collectionFull,
  saving,
  confirm,
  saveDirect,
}: Props) {
  const { data, destination } = useStudio()
  const { route, targets, active } = board
  const entry = targets[active]
  const popup = verification.popups?.[active]
  const grid = verification.valid?.fingerprints[active]?.target?.layoutGroup
  const enabled = data.policies.find((p) => p.id === route.policyId)?.enabled
  const effect = !enabled
    ? '启用策略后生效'
    : destination.replace && !destination.replace.enabled
      ? '原目标已停用'
      : '保存后生效'
  const others = affected(board, data)
  const needsConfirmation = !!entry && requiresCandidateChoice(entry.fields)
  const problem =
    routeProblem(board, data, url) ||
    (needsConfirmation ? '请在上方 AI 对话中确认定位方式' : verification.problem)
  const canSave = !readOnly && !problem && !!verification.valid

  // 按目标类型（常规元素 / 网格卡片与行列 / 悬浮面板展开与收起态）拼装精确的高亮证明文案
  let proofMessage = '当前页已高亮 ' + verification.count + ' 项'
  if (targets.length === 1 && grid) {
    const count = verification.count
    if (count === 1) proofMessage = '已高亮 1 张卡片'
    else if (grid.cells?.length) proofMessage = '已高亮 ' + count + ' 个卡位'
    else if (grid.row) proofMessage = '已高亮第 ' + grid.row + ' 行 · ' + count + ' 张卡片'
    else if (grid.column) proofMessage = '已高亮第 ' + grid.column + ' 列 · ' + count + ' 张卡片'
    else proofMessage = '已高亮整块区域 · ' + count + ' 张卡片'
  }
  if (popup === 'open') proofMessage = '已高亮所选悬浮范围'
  if (popup === 'closed') proofMessage = '面板已收起 · 展开时已核验'
  return (
    <footer className="cap-footer">
      {entry && (
        <>
          {!!others.length && (
            <div className="line cap-impact">
              <span title={others.map((t) => t.name).join('、')}>
                另有 {others.length} 个目标共用原网址
              </span>
              <Select
                size="small"
                aria-label="网址修改范围"
                value={route.scope}
                disabled={readOnly}
                options={[
                  { value: 'current', label: '仅改草稿目标' },
                  { value: 'all', label: '全部一起修改' },
                ]}
                onChange={(scope) => apply({ ...board, route: { ...route, scope } })}
              />
            </div>
          )}
          <div className="line cap-state" role="status">
            {error || problem ? (
              <span className="warn">
                <CircleAlert size={14} />
                {error || problem}
              </span>
            ) : verification.valid ? (
              <>
                <strong className={verification.masked ? 'accent' : 'good'} data-testid="proof">
                  {verification.masked ? (
                    <>
                      <Eye size={15} />
                      {popup === 'closed'
                        ? '预览已开启 · 悬停展开查看'
                        : '正在预览' + masks[entry.mask]}
                    </>
                  ) : (
                    <>
                      <CircleCheck size={15} />
                      {proofMessage}
                    </>
                  )}
                  {targets.length > 1 &&
                    (verification.masked
                      ? ' · 目标 ' + (active + 1)
                      : ' · ' + targets.length + ' 个目标')}
                </strong>
                <small>
                  {verification.masked && popup !== 'closed' && entry.mask === 'transparent'
                    ? '外观不变，无法点击'
                    : effect}
                </small>
              </>
            ) : (
              <span className="muted">
                <LoaderCircle size={14} className="spin" />
                正在检查当前页…
              </span>
            )}
            {!verification.valid &&
              !verification.checking &&
              popup !== 'invalid' &&
              !requiresCandidateChoice(entry.fields) && (
                <button className="link" disabled={readOnly} onClick={verification.retry}>
                  <RefreshCw size={13} />
                  重新检查
                </button>
              )}
          </div>
        </>
      )}
      <div className="line cap-footer-actions">
        {entry && (
          <div className="actions cap-save-actions">
            <Button
              className="flex"
              type="primary"
              data-testid="confirm-target"
              disabled={!canSave || collectionFull}
              onClick={confirm}
            >
              {editing ? '确认修改并返回清单' : '加入清单'}
            </Button>
            {saveDirect && (
              <Button
                className="flex"
                data-testid="save-target"
                disabled={!canSave}
                loading={saving}
                title="仅保存当前目标"
                onClick={saveDirect}
              >
                直接保存
              </Button>
            )}
          </div>
        )}
      </div>
      {collectionFull && <small className="warn">采集清单已满，请先保存或移出部分目标。</small>}
      {entry && sharedChange && (
        <small className="warn">
          {editing ? '确认修改' : '加入清单'}后，清单目标会共用修改后的网址和保存位置。
        </small>
      )}
    </footer>
  )
}
