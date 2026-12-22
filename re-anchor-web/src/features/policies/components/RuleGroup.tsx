/**
 * 本文件职责：渲染单条网址规则的折叠分组卡片（RuleGroup）及其下属的屏蔽目标表格行（TargetRow）。
 * 在界面/业务链路中的位置：位于 src/features/policies/components/，展示于访问策略主区的规则列表中，支持发起规则级采集、编辑、删除与查看目标详情。
 */

import { useState } from 'react'
import { Button } from 'antd'
import { ChevronDown, Fingerprint, Globe2, MousePointerClick } from 'lucide-react'
import type { Detail, Rule, Target } from '../../../lib/contracts'
import { api } from '../../../lib/bridge'
import { useAction, useStudio } from '../../../shared/hooks/useStudio'
import { masks, matchLabel } from '../../../shared/utils/rules'
import type { EditorState } from './Editor'
import { Remove, Toggle } from './PolicyControls'

/** 规则组透传给各目标行的操作回调与父策略启用态。 */
type RowActions = {
  policyEnabled: boolean
  edit: (state: EditorState) => void
  inspect: (detail: Detail) => void
}

/** 单个屏蔽目标的表格行，点击名称或「详情」时按需拉取包含快照正文的完整目标详情。 */
function TargetRow({ target, policyEnabled, edit, inspect }: RowActions & { target: Target }) {
  const { perform, pending } = useAction()
  const mode = matchLabel(target.fingerprint)
  const mask = masks[target.mask]

  /** 按目标 ID 异步加载含截图与冻结 DOM 的完整详情并打开详情弹窗。 */
  function load() {
    void perform(async () => {
      const detail = await api<Detail>('/targets/' + target.id)
      inspect(detail)
    })
  }
  return (
    <tr className="target-row">
      <th scope="row">
        <button className="target-name" onClick={load} disabled={pending} title="查看目标详情">
          <strong>{target.name}</strong>
        </button>
        <small className="compact-target-info">
          {mode} · {mask}
        </small>
      </th>
      <td className="target-config">{mode}</td>
      <td className="target-config">{mask}</td>
      <td>
        <Toggle target={target} policyEnabled={policyEnabled} />
      </td>
      <td>
        <div className="actions">
          <Button
            size="small"
            type="text"
            aria-label={'查看详情「' + target.name + '」'}
            onClick={load}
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
          <Remove kind="targets" item={target} />
        </div>
      </td>
    </tr>
  )
}

/**
 * 网址规则分组卡片组件。
 * 顶部展示规则名、目标数量、采集/编辑/删除入口及可折叠的网址正则表达式，下方以表格列出该规则下的全部屏蔽目标。
 *
 * @param props.rule 当前网址规则实体
 * @param props.policyEnabled 所属策略当前是否启用
 * @param props.edit 打开规则或目标编辑弹窗回调
 * @param props.inspect 打开目标详情弹窗回调
 */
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
            {rule.blockPage ? (
              <small>{actions.policyEnabled ? '整页屏蔽中' : '整页屏蔽 · 已停用'}</small>
            ) : (
              <small>{rows.length} 个目标</small>
            )}
          </button>
          <div className="actions">
            {!rule.blockPage && (
              <Button
                size="small"
                icon={<MousePointerClick size={14} />}
                onClick={() => switchTo('browse', { policyId: rule.policyId, ruleId: rule.id })}
              >
                采集目标
              </Button>
            )}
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
        (rule.blockPage ? (
          <p className="note">
            整页规则不需要采集元素。
            {rows.length > 0 && `已保留 ${rows.length} 个元素目标，取消整页屏蔽后可继续编辑。`}
          </p>
        ) : rows.length ? (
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
