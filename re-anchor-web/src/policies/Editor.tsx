import { useState } from 'react'
import { Button, Input } from 'antd'
import type { Policy, Rule, Target, Appearance } from '../contracts'
import { Sheet } from '../shared/components'
import { AppearanceField, PatternField, MaskField } from '../shared/Controls'
import { defaultMask, testPattern } from '../shared/rules'
import { api } from '../bridge'
import { useAction, useStudio } from '../shared/hooks'

export type EditorState =
  | { kind: 'policies'; item?: Policy }
  | { kind: 'rules'; item?: Rule; policyId: string }
  | { kind: 'targets'; item: Target }
const labels = { policies: '策略', rules: '网址规则', targets: '屏蔽目标' }
export function Editor({
  state,
  close,
  created,
}: {
  state: EditorState
  close: () => void
  created: (id: string) => void
}) {
  const { env, reload, data } = useStudio()
  const { perform, pending } = useAction()
  const [name, rename] = useState(state.item?.name || '')
  const [pattern, edit] = useState(state.kind === 'rules' ? state.item?.pattern || '' : '')
  const target = state.kind === 'targets' ? state.item : undefined
  const [mask, setMask] = useState(target?.mask ?? defaultMask)
  const [appearance, setAppearance] = useState<Appearance>(target?.appearance ?? { kind: 'none' })
  const rule = state.kind === 'rules' ? state.item : undefined
  const example = rule && data.targets.find((t) => t.ruleId === rule.id)?.url
  async function save() {
    const path = '/' + state.kind
    const body = {
      name: name.trim(),
      ...(state.kind === 'rules'
        ? { pattern }
        : state.kind === 'targets'
          ? { mask, appearance }
          : {}),
    }
    if (state.item) await api(path + '/' + state.item.id, 'PATCH', body)
    else if (state.kind === 'rules') await api(path, 'POST', { ...body, policyId: state.policyId })
    else created((await api<Policy>(path, 'POST', { ...body, envId: env.id })).id)
    await reload()
    close()
  }
  const invalid =
    state.kind === 'rules'
      ? !!testPattern(pattern, '').error
      : target && appearance.kind === 'region' && !appearance.css?.trim()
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
          {rule && rule.pattern !== pattern && (
            <p className="note caution">修改范围会重置关联目标的统计和待办。</p>
          )}
        </>
      )}
      {!state.item && state.kind === 'policies' && (
        <p className="note">新策略默认停用。可以先添加多条网址规则和目标，再统一启用。</p>
      )}
      {target && (
        <>
          <MaskField value={mask} set={setMask} />
          <AppearanceField value={appearance} set={setAppearance} />
          {JSON.stringify(target.appearance) !== JSON.stringify(appearance) && (
            <small className="warn">更改出现条件会重置这个目标的统计和待办。</small>
          )}
        </>
      )}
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
