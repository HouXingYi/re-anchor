import { Button } from 'antd'
import { Check, MousePointerClick, ShieldCheck } from 'lucide-react'
import { useStudio } from '../shared/hooks'
import { activeTargets, masks, parentOf } from '../shared/rules'
import type { Saved } from './publish'

export function Guide({
  url,
  start,
  saved,
  disabled,
  error,
  cancel,
}: {
  url: string
  start: () => void
  saved?: Saved
  disabled: boolean
  error?: string
  cancel?: () => void
}) {
  const { data, destination, switchTo, hits } = useStudio()
  const relevant = activeTargets(data, url)
  const policy = data.policies.find((p) => p.id === destination.policyId)
  const rule = data.rules.find((r) => r.id === destination.ruleId)
  return (
    <div className={cancel ? 'cap-fields cap-picking' : 'cap-fields'}>
      {saved ? (
        <div className="note positive">
          <Check size={17} />
          <div>
            <strong>
              已保存
              {saved.targets.length === 1
                ? '「' + saved.targets[0].name + '」'
                : saved.targets.length + ' 个目标'}
            </strong>
            <p>
              {saved.policy.enabled
                ? '策略已启用，已开启的目标将实时生效。'
                : '策略已停用，启用后生效。可以继续采集。'}
            </p>
            <button
              className="link"
              onClick={() =>
                switchTo('policies', { policyId: saved.policy.id, ruleId: saved.rule.id })
              }
            >
              查看策略
            </button>
          </div>
        </div>
      ) : (
        policy && (
          <small>
            保存至「{policy.name}」{rule && ' / ' + rule.name}
          </small>
        )
      )}
      <article className="cap-guide">
        <h3>{cancel ? '在左侧网页点选目标' : '屏蔽目标'}</h3>
        <p>
          {cancel ? (
            <>
              蓝框圈出将要选中的范围，单击即可选中。
              <br />
              选中后可用「选择层级」缩小或扩大范围。
              <br />
              鼠标停在展开的悬浮面板上时，按 <kbd>F8</kbd> 可以选中整块。
            </>
          ) : (
            '可以直接点选网页上的按钮或区域。'
          )}
        </p>
        {cancel ? (
          <Button block onClick={cancel}>
            取消点选 <kbd>Esc</kbd>
          </Button>
        ) : (
          <Button
            data-testid="pick"
            block
            type="primary"
            icon={<MousePointerClick size={16} />}
            disabled={disabled}
            onClick={start}
          >
            点选目标
          </Button>
        )}
      </article>
      {error && (
        <p role="alert" className="warn">
          {error}
        </p>
      )}
      {!cancel && (
        <div className="line">
          <h3>
            <ShieldCheck size={15} className="accent" />
            当前页面
          </h3>
          <small>
            {relevant.length
              ? relevant.filter((t) => hits.includes(t.id)).length +
                ' / ' +
                relevant.length +
                ' 个目标命中'
              : '暂无生效的规则'}
          </small>
        </div>
      )}
      {!cancel &&
        relevant.map((t) => (
          <div className="line cap-hit" key={t.id}>
            <div className="flex">
              <strong>{t.name}</strong>
              <p className="muted">
                {parentOf(data, t).policy?.name} · {masks[t.mask]}
              </p>
            </div>
            <small className={hits.includes(t.id) ? 'good' : ''}>
              {hits.includes(t.id) ? '已命中' : '暂未命中'}
            </small>
          </div>
        ))}
    </div>
  )
}
