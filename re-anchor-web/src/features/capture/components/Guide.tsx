/**
 * 本文件职责：在采集面板尚未选中草稿目标（或正在网页点选期间）展示操作引导卡、上次保存成功回执及当前页面已生效的策略命中列表。
 * 在界面/业务链路中的位置：位于 src/features/capture/components/，由 Capture 的 Round 在空草稿态或目标点选态下渲染于下方设置区。
 */

import { Button } from 'antd'
import { Check, MousePointerClick, ShieldBan, ShieldCheck } from 'lucide-react'
import { useStudio } from '../../../shared/hooks/useStudio'
import { activeTargets, masks, parentOf } from '../../../shared/utils/rules'
import type { Saved } from '../services/publish'

/**
 * 采集引导与当前页命中概览组件。
 *
 * @param props.url 当前浏览器所在网址
 * @param props.start 启动网页元素点选模式的回调
 * @param props.saved 最近一次保存成功后的结果回执（存在未完成草稿时不展示）
 * @param props.disabled 是否禁用点选启动按钮
 * @param props.error 点选或操作失败时的警告文案
 * @param props.cancel 传入时表示当前正处于网页点选状态，展示操作说明与取消按钮
 */
export function Guide({
  url,
  start,
  blockPage,
  saved,
  disabled,
  error,
  cancel,
}: {
  url: string
  start: () => void
  blockPage: () => void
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
        <h3>{cancel ? '在左侧网页点选目标' : '选择屏蔽对象'}</h3>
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
            '点选网页上的按钮或区域，也可以直接屏蔽整页。'
          )}
        </p>
        {cancel ? (
          <Button block onClick={cancel}>
            取消点选 <kbd>Esc</kbd>
          </Button>
        ) : (
          <div className="cap-object-actions">
            <Button
              data-testid="pick"
              type="primary"
              icon={<MousePointerClick size={16} />}
              disabled={disabled}
              onClick={start}
            >
              点选目标
            </Button>
            <Button
              data-testid="block-current"
              icon={<ShieldBan size={16} />}
              disabled={disabled}
              onClick={blockPage}
            >
              屏蔽整页
            </Button>
          </div>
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
