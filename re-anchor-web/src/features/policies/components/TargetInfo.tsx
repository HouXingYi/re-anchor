/**
 * 本文件职责：展示单个屏蔽目标的详细审计信息弹窗（所属策略与规则、采集意图、原始网址、匹配范围、元素指纹 JSON、截图预览），并提供「打开页面快照」与「重新采集」入口。
 * 在界面/业务链路中的位置：位于 src/features/policies/components/，由 Policies 在用户点击某条目标时挂载呈现。
 */

import { Button } from 'antd'
import { MousePointerClick } from 'lucide-react'
import type { Detail } from '../../../lib/contracts'
import { Sheet } from '../../../shared/components/Primitives'
import { Images } from '../../../shared/components/FrozenView'
import { masks, matchLabel, parentOf } from '../../../shared/utils/rules'
import { useStudio } from '../../../shared/hooks/useStudio'

/**
 * 屏蔽目标详情弹窗组件。
 *
 * @param props.target 包含完整快照信息的目标详情对象
 * @param props.close 关闭详情弹窗回调
 * @param props.view 切换到全屏冻结页面快照查看器（FrozenView）的回调
 */
export function TargetInfo({
  target,
  close,
  view,
}: {
  target: Detail
  close: () => void
  view: () => void
}) {
  const { data, switchTo } = useStudio()
  const { rule, policy } = parentOf(data, target)
  const fp = target.fingerprint
  return (
    <Sheet title={target.name} close={close} width={720}>
      <div className="line">
        <strong>
          {policy?.name} / {rule?.name}
        </strong>
        <span className="badge">{masks[target.mask]}</span>
      </div>
      <dl className="props">
        <dt>采集意图</dt>
        <dd>{fp.intent}</dd>
        <dt>采集网址</dt>
        <dd>{target.url}</dd>
        <dt>匹配范围</dt>
        <dd>{matchLabel(fp)}</dd>
        {fp.schemaVersion === 2 && fp.enginePolicy === 'css-v1' && (
          <>
            <dt>CSS 选择器</dt>
            <dd>
              <code>{fp.selector}</code>
            </dd>
          </>
        )}
      </dl>
      <details>
        <summary>查看元素指纹</summary>
        <pre>{JSON.stringify(fp, null, 2)}</pre>
      </details>
      <div className="line">
        <h3>采集时的页面</h3>
        <Button size="small" data-testid="open-target-snapshot" onClick={view}>
          打开页面快照
        </Button>
      </div>
      <Images snapshot={target.snapshot} />
      {policy?.enabled && target.enabled && (
        <small className="muted">如果原目标仍被屏蔽，可以先关闭目标开关，再重新点选。</small>
      )}
      <div className="actions">
        <Button
          type="primary"
          data-testid="recapture-target"
          icon={<MousePointerClick size={15} />}
          onClick={() => {
            close()
            void switchTo('browse', {
              ruleId: target.ruleId,
              policyId: policy?.id,
              replace: target,
            })
          }}
        >
          重新采集
        </Button>
      </div>
    </Sheet>
  )
}
