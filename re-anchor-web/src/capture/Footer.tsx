import { Button, Select } from 'antd'
import { CircleCheck, CircleAlert, Eye, LoaderCircle, RefreshCw } from 'lucide-react'
import { useStudio } from '../shared/hooks'
import { masks } from '../shared/rules'
import { affected, routeProblem, type Board } from './board'
import { requiresCandidateChoice } from './plan'
import type { useVerification } from './verification'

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
  const grid = verification.valid?.fingerprints[active]?.target.layoutGroup
  const enabled = data.policies.find((p) => p.id === route.policyId)?.enabled
  const effect = !enabled
    ? '启用策略后生效'
    : destination.replace && !destination.replace.enabled
      ? '原目标已停用'
      : '保存后生效'
  const others = affected(board, data)
  const problem = routeProblem(board, data, url) || verification.problem
  const canSave = !readOnly && !problem && !!verification.valid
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
