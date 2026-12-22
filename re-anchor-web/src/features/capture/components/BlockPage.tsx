import { useState } from 'react'
import { Button, Input, Select } from 'antd'
import { Eye, Globe2, ShieldBan } from 'lucide-react'
import { api } from '../../../lib/bridge'
import type { PageCapture, Policy } from '../../../lib/contracts'
import { Sheet } from '../../../shared/components/Primitives'
import { useAction, useStudio } from '../../../shared/hooks/useStudio'
import type { ViewState } from '../../studio/components/Browser'
import { pagePattern, type PageScope } from '../services/pageCapture'

export function BlockPage({
  page,
  preferred,
  close,
  disabled,
  hasDraft,
}: {
  page: ViewState
  preferred?: string
  close: () => void
  disabled: boolean
  hasDraft: boolean
}) {
  const { data, envId, tabId, tabActivation, reload } = useStudio()
  const { perform, pending, message } = useAction()
  const { url } = page
  const host = new URL(url).host
  const [scope, setScope] = useState<PageScope>('exact')
  const [name, rename] = useState((page.title?.trim() || host).slice(0, 160))
  const [preview, setPreview] = useState(false)
  const [policyId, choose] = useState(
    () =>
      data.policies.find((p) => p.id === preferred)?.id ??
      data.policies.find((p) => p.enabled && p.name === '整页屏蔽')?.id ??
      '',
  )
  const [policyName, setPolicyName] = useState('整页屏蔽')
  const policy = data.policies.find((p) => p.id === policyId)
  const pattern = pagePattern(url, scope)
  const paused = policy?.enabled === false
  const duplicate = data.rules.find(
    (r) => r.blockPage && r.policyId === policyId && r.pattern === pattern,
  )
  const problem =
    pattern.length > 4096
      ? '网址过长，请尝试忽略参数。'
      : duplicate
        ? '此策略已有相同的整页规则「' + duplicate.name + '」。请在访问策略中管理。'
        : policyId && !policy
          ? '策略已删除，请重新选择。'
          : ''

  async function save() {
    const body: PageCapture = {
      envId,
      url,
      blockPage: true,
      ruleName: name.trim(),
      pattern,
      ...(policyId ? { policyId } : { policyName: policyName.trim() }),
    }
    const saved = await api<{ policy: Policy }>('/captures', 'POST', body, tabId, tabActivation)
    close()
    void message.success(
      saved.policy.enabled
        ? '已保存整页屏蔽规则'
        : '已保存到「' + saved.policy.name + '」。在访问策略中启用后生效。',
    )
    await reload()
  }

  return (
    <Sheet title="屏蔽整页" close={close} locked={pending} width={500}>
      <div className="page-capture-url">
        <Globe2 size={17} />
        <div>
          <strong>{host}</strong>
          <p>{scope === 'path' ? url.split(/[?#]/)[0] : url}</p>
        </div>
      </div>
      <div className="page-capture-scope">
        <strong>屏蔽范围</strong>
        <div role="group" aria-label="屏蔽范围">
          <button
            aria-pressed={scope === 'exact'}
            disabled={pending}
            onClick={() => setScope('exact')}
          >
            仅当前网址
          </button>
          <button
            aria-pressed={scope === 'path'}
            disabled={pending}
            onClick={() => setScope('path')}
          >
            同一路径的所有网址
          </button>
        </div>
        <small>
          {scope === 'path'
            ? '忽略问号和 # 后的内容。其他路径不受影响。'
            : /[?#]/.test(url)
              ? '参数和锚点会保存到规则中。含敏感信息时，请选择同一路径。'
              : '完整网址相同时才会拦截，带不同参数的页面仍可打开。'}
        </small>
      </div>
      <label>
        规则名称
        <Input
          aria-label="规则名称"
          value={name}
          maxLength={160}
          disabled={pending}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      <div className="page-capture-policy">
        <strong>保存到</strong>
        <Select
          aria-label="保存到策略"
          value={policyId}
          onChange={choose}
          disabled={pending}
          options={[
            { value: '', label: '＋ 新建策略' },
            ...data.policies.map((p) => ({
              value: p.id,
              label: p.name + (p.enabled ? ' · 已启用' : ' · 已停用'),
            })),
          ]}
        />
        {!policyId && (
          <Input
            aria-label="新策略名称"
            placeholder="新策略名称"
            maxLength={160}
            value={policyName}
            disabled={pending}
            onChange={(e) => setPolicyName(e.target.value)}
          />
        )}
      </div>
      <p className={problem || paused ? 'note caution' : 'note'} role="status">
        {problem ||
          (paused
            ? '此策略已停用。保存后不会拦截，需在「访问策略」中启用。'
            : (policy ? '策略已启用。' : '将创建并启用新策略。') +
              '当前页和其他匹配的标签页将立即显示访问受限页。')}
        {hasDraft && ' 元素草稿和清单会保留，不会一起提交。'}
      </p>
      {preview && (
        <div className="page-capture-preview" data-testid="page-preview">
          <ShieldBan size={30} />
          <strong>此页面已被限制访问</strong>
          <small>命中整页屏蔽规则「{name.trim() || host}」</small>
        </div>
      )}
      <div className="line">
        <Button
          type="link"
          icon={<Eye size={15} />}
          data-testid="preview-page"
          aria-expanded={preview}
          onClick={() => setPreview(!preview)}
        >
          {preview ? '收起预览' : '预览效果'}
        </Button>
        <div className="actions">
          <Button data-testid="cancel-page" onClick={close} disabled={pending}>
            取消
          </Button>
          <Button
            type="primary"
            data-testid="save-page"
            loading={pending}
            disabled={disabled || !!problem || !name.trim() || (!policyId && !policyName.trim())}
            onClick={() => perform(save)}
          >
            {paused ? '保存规则' : '确认屏蔽'}
          </Button>
        </div>
      </div>
    </Sheet>
  )
}
