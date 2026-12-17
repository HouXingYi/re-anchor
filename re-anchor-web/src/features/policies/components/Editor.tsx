/**
 * 本文件职责：提供策略管理页中「访问策略 / 网址规则 / 屏蔽目标」三类实体的统一新建与编辑模态弹窗。
 * 在界面/业务链路中的位置：位于 src/features/policies/components/，由 Policies 主页按需挂载，提交后触发工作台全量清单重载。
 */

import { useState } from 'react'
import { Button, Input } from 'antd'
import type { Policy, Rule, Target } from '../../../lib/contracts'
import { Sheet } from '../../../shared/components/Primitives'
import { PatternField, MaskField } from '../../../shared/components/Controls'
import { defaultMask, testPattern } from '../../../shared/utils/rules'
import { api } from '../../../lib/bridge'
import { useAction, useStudio } from '../../../shared/hooks/useStudio'

/** 编辑弹窗的状态联合类型：区分新建/编辑策略、新建/编辑规则、编辑目标三种模式。 */
export type EditorState =
  | { kind: 'policies'; item?: Policy }
  | { kind: 'rules'; item?: Rule; policyId: string }
  | { kind: 'targets'; item: Target }

/** 各资源类型对应的弹窗标题名词。 */
const labels = { policies: '策略', rules: '网址规则', targets: '屏蔽目标' }

/**
 * 策略/规则/目标通用编辑弹窗组件。
 *
 * @param props.state 当前编辑目标类型及实体数据
 * @param props.close 关闭弹窗回调
 * @param props.created 新建访问策略成功后回调，用于自动选中新建的策略
 */
export function Editor({
  state,
  close,
  created,
}: {
  state: EditorState
  close: () => void
  created: (id: string) => void
}) {
  const { envId, reload, data } = useStudio()
  const { perform, pending } = useAction()
  const [name, rename] = useState(state.item?.name || '')
  const [pattern, edit] = useState(state.kind === 'rules' ? state.item?.pattern || '' : '')
  const target = state.kind === 'targets' ? state.item : undefined
  const [mask, setMask] = useState(target?.mask ?? defaultMask)
  const rule = state.kind === 'rules' ? state.item : undefined
  // 编辑规则时自动取该规则下首个目标的采集网址，作为 PatternField 的默认测试样例
  const example = rule && data.targets.find((t) => t.ruleId === rule.id)?.url

  /** 根据编辑模式发起 POST 创建或 PATCH 更新请求，完成后刷新清单并关闭弹窗。 */
  async function save() {
    const path = '/' + state.kind
    const body = {
      name: name.trim(),
      ...(state.kind === 'rules' ? { pattern } : state.kind === 'targets' ? { mask } : {}),
    }
    if (state.item) await api(path + '/' + state.item.id, 'PATCH', body)
    else if (state.kind === 'rules') await api(path, 'POST', { ...body, policyId: state.policyId })
    else created((await api<Policy>(path, 'POST', { ...body, envId })).id)
    await reload()
    close()
  }
  const invalid = state.kind === 'rules' && !!testPattern(pattern, '').error
  return (
    <Sheet
      title={(state.item ? '编辑' : '新建') + labels[state.kind]}
      close={close}
      locked={pending}
    >
      <label>
        名称
        <Input
          autoFocus
          aria-label="名称"
          value={name}
          maxLength={160}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      {state.kind === 'rules' && (
        <>
          <PatternField value={pattern} set={edit} url={example || ''} />
          <small>
            完整网址包含协议、参数和 Hash。也可以到「浏览与采集」点选目标，让 AI
            根据当前页面生成正则。
          </small>
        </>
      )}
      {!state.item && state.kind === 'policies' && (
        <p className="note">新策略默认停用。可以先添加多条网址规则和目标，再统一启用。</p>
      )}
      {target && <MaskField value={mask} set={setMask} />}
      <Button
        type="primary"
        loading={pending}
        disabled={!name.trim() || !!invalid}
        onClick={() => perform(save)}
      >
        {state.item ? '保存修改' : '确认创建'}
      </Button>
    </Sheet>
  )
}
