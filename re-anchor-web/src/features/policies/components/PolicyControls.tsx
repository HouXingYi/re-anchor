/**
 * 本文件职责：提供访问策略管理页复用的两类原子控制组件——带级联影响说明的删除气泡（Remove）与策略/目标启停开关（Toggle）。
 * 在界面/业务链路中的位置：位于 src/features/policies/components/，被 Policies 主栏与 RuleGroup 规则目标行调用。
 */

import { useId } from 'react'
import { Button, Popconfirm, Switch } from 'antd'
import type { Policy, Rule, Target } from '../../../lib/contracts'
import { api } from '../../../lib/bridge'
import { useAction, useStudio } from '../../../shared/hooks/useStudio'

/** 各层级资源删除按钮文案与级联删除影响说明。 */
const deletion = {
  policies: { label: '删除策略', impact: '策略下的全部网址规则和屏蔽目标也会被删除。' },
  rules: { label: '删除规则', impact: '这条规则下的全部屏蔽目标也会被删除。' },
  targets: { label: '删除', impact: '屏蔽目标和当前页面快照会一起删除。' },
}

/**
 * 策略、网址规则或屏蔽目标的删除二次确认气泡组件。
 * 确认后调用对应 REST DELETE 接口并刷新全量策略清单。
 *
 * @param props.kind 资源类型（policies / rules / targets）
 * @param props.item 待删除的资源实体
 */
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

/** 开关组件属性：传入 policy 控制整条策略；传入 target + policyEnabled 控制单个屏蔽目标。 */
type ToggleProps = { policy: Policy } | { target: Target; policyEnabled: boolean }

/**
 * 策略与屏蔽目标共用的启停开关组件。
 * 当单个目标处于开启状态但所属策略已停用时，会标注「策略已停用」的暂停提示状态。
 *
 * @param props 策略对象或屏蔽目标及其父策略启用状态
 */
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
