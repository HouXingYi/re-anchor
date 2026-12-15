import { useId } from 'react'
import { Button, Popconfirm, Switch } from 'antd'
import type { Policy, Rule, Target } from '../contracts'
import { api } from '../bridge'
import { useAction, useStudio } from '../shared/hooks'

const deletion = {
  policies: { label: '删除策略', impact: '策略下的全部网址规则和屏蔽目标也会被删除。' },
  rules: { label: '删除规则', impact: '这条规则下的全部屏蔽目标也会被删除。' },
  targets: { label: '删除', impact: '屏蔽目标和当前页面快照会一起删除。' },
}

export function Remove({
  kind,
  item,
}: {
  kind: keyof typeof deletion
  item: Policy | Rule | Target
}) {
  const { reload } = useStudio()
  const { perform, pending } = useAction()
  const { label, impact } = deletion[kind]
  return (
    <Popconfirm
      title={
        <span className="wrap">
          {label}「{item.name}」？
        </span>
      }
      description={impact}
      okText="删除"
      cancelText="取消"
      okButtonProps={{ danger: true }}
      styles={{ root: { maxWidth: 340 } }}
      onConfirm={() =>
        perform(async () => {
          await api('/' + kind + '/' + item.id, 'DELETE')
          await reload()
        })
      }
    >
      <Button
        type="text"
        className="remove-action"
        size="small"
        aria-label={label + '「' + item.name + '」'}
        danger
        disabled={pending}
      >
        {label}
      </Button>
    </Popconfirm>
  )
}

type ToggleProps = { policy: Policy } | { target: Target; policyEnabled: boolean }

export function Toggle(props: ToggleProps) {
  const statusId = useId()
  const policy = 'policy' in props
  const record = policy ? props.policy : props.target
  const paused = !policy && !props.policyEnabled && record.enabled
  const { reload } = useStudio()
  const { perform, pending } = useAction()
  const label = policy ? '启用策略' : '屏蔽目标'
  const status = policy
    ? record.enabled
      ? '策略已启用'
      : '策略已停用'
    : record.enabled
      ? '已开启'
      : '已关闭'
  return (
    <label
      className={paused ? 'policy-toggle paused' : 'policy-toggle'}
      title={policy ? '控制这条策略下的所有目标' : '仅控制这个目标，需同时启用所属策略'}
    >
      <Switch
        checked={record.enabled}
        size={policy ? 'default' : 'small'}
        loading={pending}
        aria-label={label + '「' + record.name + '」'}
        aria-describedby={statusId}
        data-testid={policy ? 'policy-switch' : 'target-switch'}
        onChange={(enabled) =>
          perform(async () => {
            await api((policy ? '/policies/' : '/targets/') + record.id, 'PATCH', { enabled })
            await reload()
          })
        }
      />
      <span id={statusId}>
        {status}
        {paused && <small>策略已停用</small>}
      </span>
    </label>
  )
}
