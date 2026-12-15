import { useState } from 'react'
import { Button } from 'antd'
import { ChevronDown, Fingerprint, Globe2, MousePointerClick, Sparkles } from 'lucide-react'
import type { Detail, Rule, Target } from '../contracts'
import { api } from '../bridge'
import { useAction, useStudio } from '../shared/hooks'
import { health, masks, modeOf, modes } from '../shared/rules'
import type { EditorState } from './Editor'
import { Remove, Toggle } from './PolicyControls'

type RowActions = {
  policyEnabled: boolean
  edit: (state: EditorState) => void
  inspect: (detail: Detail) => void
}

function TargetRow({ target, policyEnabled, edit, inspect }: RowActions & { target: Target }) {
  const { perform, pending } = useAction()
  const { switchTo } = useStudio()
  const mode = modes[modeOf(target.fingerprint)]
  const mask = masks[target.mask]
  function load(heal = false) {
    void perform(async () => {
      const detail = await api<Detail>('/targets/' + target.id)
      if (heal) await switchTo('healing', {}, detail)
      else inspect(detail)
    })
  }
  return (
    <tr className="target-row">
      <th scope="row">
        <button
          className="target-name"
          onClick={() => load()}
          disabled={pending}
          title="查看目标详情"
        >
          <strong>{target.name}</strong>
        </button>
        <small className="compact-target-info">
          {mode} · {mask}
        </small>
      </th>
      <td className="target-config">{mode}</td>
      <td className="target-config">{mask}</td>
      <td className="target-health">{health(target)}</td>
      <td>
        <Toggle target={target} policyEnabled={policyEnabled} />
      </td>
      <td>
        <div className="actions">
          <Button
            size="small"
            type="text"
            aria-label={'查看详情「' + target.name + '」'}
            onClick={() => load()}
            disabled={pending}
          >
            详情
          </Button>
          <Button
            size="small"
            type="text"
            aria-label={'编辑目标「' + target.name + '」'}
            onClick={() => edit({ kind: 'targets', item: target })}
          >
            编辑
          </Button>
          <Button
            onClick={() => load(true)}
            disabled={pending}
            size="small"
            type="text"
            icon={<Sparkles size={14} />}
            aria-label={'AI 自愈「' + target.name + '」'}
            data-testid="heal-target"
          >
            AI 自愈
          </Button>
          <Remove kind="targets" item={target} />
        </div>
      </td>
    </tr>
  )
}

export function RuleGroup({ rule, ...actions }: RowActions & { rule: Rule }) {
  const { data, switchTo } = useStudio()
  const rows = data.targets.filter((t) => t.ruleId === rule.id)
  const [open, expand] = useState(true)
  return (
    <article className="rule-group">
      <header>
        <div className="line">
          <button className="rule-handle" aria-expanded={open} onClick={() => expand(!open)}>
            <ChevronDown size={16} />
            <Globe2 className="accent" size={16} />
            <strong>{rule.name}</strong>
            <small>{rows.length} 个目标</small>
          </button>
          <div className="actions">
            <Button
              size="small"
              icon={<MousePointerClick size={14} />}
              onClick={() => switchTo('browse', { policyId: rule.policyId, ruleId: rule.id })}
            >
              采集目标
            </Button>
            <Button
              size="small"
              type="text"
              onClick={() => actions.edit({ kind: 'rules', item: rule, policyId: rule.policyId })}
            >
              编辑规则
            </Button>
            <Remove kind="rules" item={rule} />
          </div>
        </div>
        {open && (
          <div className="rule-pattern">
            <small>网址正则</small>
            <code>{rule.pattern}</code>
          </div>
        )}
      </header>
      {open &&
        (rows.length ? (
          <table className="target-list" aria-label={rule.name + '的屏蔽目标'}>
            <thead>
              <tr>
                <th scope="col">屏蔽目标</th>
                <th scope="col" className="target-config">
                  匹配范围
                </th>
                <th scope="col" className="target-config">
                  屏蔽方式
                </th>
                <th
                  scope="col"
                  className="target-health"
                  title="最近 10 次符合出现条件时，成功找到目标的比例"
                >
                  健康度
                </th>
                <th scope="col" className="target-status">
                  屏蔽开关
                </th>
                <th scope="col" className="target-actions">
                  操作
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <TargetRow key={t.id} target={t} {...actions} />
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty mini">
            <Fingerprint size={22} />
            <p>点击「采集目标」，在符合这条规则的网页上选择要屏蔽的元素。</p>
          </div>
        ))}
    </article>
  )
}
