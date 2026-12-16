import { Button, Select } from 'antd'
import { CircleCheck, CircleAlert, Eye, FlaskConical, LoaderCircle, RefreshCw } from 'lucide-react'
import { useStudio } from '../shared/hooks'
import { masks } from '../shared/rules'
import { affected, routeProblem, type Board } from './board'
import type { useVerification } from './verification'

type Props = {
  board: Board
  url: string
  readOnly: boolean
  error: string
  mark: boolean
  verification: ReturnType<typeof useVerification>
  apply: (next: Board) => void
  save: () => void
  addSample: () => void
}

export function Footer({
  board,
  url,
  readOnly,
  error,
  mark,
  verification,
  apply,
  save,
  addSample,
}: Props) {
  const { data, destination } = useStudio()
  const { route, targets, active } = board
  const entry = targets[active]
  const enabled = data.policies.find((p) => p.id === route.policyId)?.enabled
  const effect = !enabled
    ? '启用策略后生效'
    : destination.replace && !destination.replace.enabled
      ? '原目标已停用'
      : '保存后生效'
  const others = affected(board, data)
  const problem = routeProblem(board, data, url) || verification.problem
  const canSave = !readOnly && !problem && !!verification.valid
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
                      正在预览{masks[entry.mask]}
                    </>
                  ) : (
                    <>
                      <CircleCheck size={15} />
                      {targets.length === 1 && verification.valid.fingerprints[0].target.layoutGroup
                        ? verification.count === 1
                          ? '已高亮 1 张卡片'
                          : '已高亮整块区域 · ' + verification.count + ' 张卡片'
                        : '当前页已高亮 ' + verification.count + ' 项'}
                    </>
                  )}
                  {targets.length > 1 &&
                    (verification.masked
                      ? ' · 目标 ' + (active + 1)
                      : ' · ' + targets.length + ' 个目标')}
                </strong>
                <small>
                  {verification.masked && entry.mask === 'transparent'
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
            {!verification.valid && !verification.checking && (
              <button className="link" disabled={readOnly} onClick={verification.retry}>
                <RefreshCw size={13} />
                重新检查
              </button>
            )}
          </div>
        </>
      )}
      <div className="line">
        <Button
          className="cap-sample"
          icon={<FlaskConical size={15} />}
          title="保留当前页面样本，供测试实验室使用"
          data-testid="sample-draft"
          disabled={readOnly || !!(entry && verification.checking)}
          onClick={addSample}
        >
          {mark ? '标注并加入测试集' : '加入测试集'}
        </Button>
        {entry && (
          <Button
            className="flex"
            type="primary"
            data-testid="save-target"
            disabled={!canSave}
            onClick={save}
          >
            {others.length && route.scope === 'all'
              ? '确认修改共享规则'
              : destination.replace
                ? '确认覆盖并保存'
                : '确认并保存'}
          </Button>
        )}
      </div>
    </footer>
  )
}
