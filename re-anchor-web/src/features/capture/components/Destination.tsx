/**
 * 本文件职责：渲染采集草稿中可折叠的「生效网址与保存位置」配置表单（目标访问策略、网址规则、完整网址正则及一键还原）。
 * 在界面/业务链路中的位置：位于 src/features/capture/components/，嵌入在 Configuration 目标配置表单内。
 */

import { Input, Select } from 'antd'
import { useStudio } from '../../../shared/hooks/useStudio'
import { PatternField } from '../../../shared/components/Controls'
import { exactPattern, ruleLabel, suggestDestination } from '../../../shared/utils/rules'
import { SettingDetails } from './SettingDetails'
import { selectRule, type Board, type Route } from '../model/board'

type Props = {
  url: string
  board: Board
  collectionSize: number
  fixedDestination: boolean
  update: (change: Partial<Route>, editing?: string) => void
}

/**
 * 目标保存归属与生效网址表单组件。
 * 当正在重新采集既有目标或采集清单中已存在既有目标（linked=true）时，锁定所属策略与规则选择器，仅允许调整正则。
 *
 * @param props.url 当前网页网址
 * @param props.board 当前采集画板
 * @param props.collectionSize 采集清单中当前目标数量
 * @param props.fixedDestination 清单中是否存在已绑定原归属的目标
 * @param props.update 更新路由配置并写入历史栈的回调
 */
export function DestinationForm({ url, board, collectionSize, fixedDestination, update }: Props) {
  const { data } = useStudio()
  const route = board.route
  const { ruleId, policyId, pattern } = route
  const linked = fixedDestination || board.targets.some((t) => t.id)
  const policy = data.policies.find((p) => p.id === policyId)
  const rules = data.rules.filter((r) => !r.blockPage && r.policyId === policyId)
  const rule = rules.find((r) => r.id === ruleId)
  const where =
    pattern === exactPattern(url)
      ? '仅当前网址'
      : rule?.pattern === pattern
        ? rule.name
        : '自定义网址'

  /** 切换所属策略时自动匹配该策略下适用于当前页的规则；若无匹配规则则保留用户已编辑的正则。 */
  function changePolicy(id: string) {
    const next = id ? suggestDestination(data, url, { policyId: id }).ruleId : ''
    const target = data.rules.find((r) => r.id === next)
    update({ policyId: id, ...selectRule(target, url), pattern: target?.pattern ?? pattern })
  }
  return (
    <SettingDetails label="生效网址" value={where} hint={pattern} testId="rules">
      <label className="cap-row">
        访问策略
        <Select
          aria-label="保存到访问策略"
          value={policyId}
          {...(linked ? { disabled: true } : {})}
          options={[
            ...data.policies.map((p) => ({
              value: p.id,
              label: p.name + (p.enabled ? ' · 已启用' : ' · 已停用'),
            })),
            { value: '', label: '＋ 新建策略' },
          ]}
          onChange={changePolicy}
        />
      </label>
      {!policy && (
        <label className="cap-row">
          策略名称
          <Input
            aria-label="新策略名称"
            placeholder="策略名称"
            value={route.policyName}
            maxLength={160}
            onChange={(e) => update({ policyName: e.target.value }, 'policyName')}
          />
        </label>
      )}
      <label className="cap-row">
        网址规则
        <Select
          aria-label="网址规则"
          value={ruleId}
          {...(linked ? { disabled: true } : {})}
          options={[
            ...rules.map((r) => ({ value: r.id, label: ruleLabel(r, url) })),
            { value: '', label: '＋ 新建网址规则' },
          ]}
          onChange={(id) =>
            update(
              selectRule(
                rules.find((r) => r.id === id),
                url,
              ),
            )
          }
        />
      </label>
      {!rule && (
        <label className="cap-row">
          规则名称
          <Input
            aria-label="新规则名称"
            placeholder="规则名称"
            value={route.ruleName}
            maxLength={160}
            onChange={(e) => update({ ruleName: e.target.value }, 'ruleName')}
          />
        </label>
      )}
      <PatternField
        value={pattern}
        set={(value) => update({ pattern: value, scope: 'current' }, 'pattern')}
        url={url}
      />
      <div className="line">
        <small>
          {collectionSize > 0
            ? '清单中的目标共用生效网址及保存位置。'
            : '可在上方粘贴其他网址测试，无需打开页面。'}
        </small>
        {pattern !== (rule?.pattern ?? exactPattern(url)) && (
          <button
            className="link"
            style={{ flexShrink: 0 }}
            onClick={() => update(selectRule(rule, url))}
          >
            还原网址
          </button>
        )}
      </div>
    </SettingDetails>
  )
}
