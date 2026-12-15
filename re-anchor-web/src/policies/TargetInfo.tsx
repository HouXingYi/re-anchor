import { Button } from 'antd'
import { FlaskConical, MousePointerClick } from 'lucide-react'
import type { Detail } from '../contracts'
import { Sheet } from '../shared/components'
import { Images } from '../shared/FrozenView'
import { appearances, health, masks, modes, modeOf, parentOf, time } from '../shared/rules'
import { useAction, useStudio } from '../shared/hooks'
import { api } from '../bridge'
import { AnalysisCard } from '../healing/AnalysisCard'

export function TargetInfo({
  target,
  close,
  view,
}: {
  target: Detail
  close: () => void
  view: () => void
}) {
  const { data, switchTo, reload } = useStudio()
  const { perform, pending } = useAction()
  const { rule, policy } = parentOf(data, target)
  const fp = target.fingerprint
  return (
    <Sheet title={target.name} close={close} width={720} locked={pending}>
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
        <dd>{modes[modeOf(fp)]}</dd>
        <dt>出现条件</dt>
        <dd>
          {appearances[target.appearance.kind]} {target.appearance.css}
        </dd>
        <dt>有效命中</dt>
        <dd>
          {target.hits} / {target.visits} 次 · 最近命中 {time(target.lastHitAt)}
        </dd>
        <dt>健康度</dt>
        <dd>
          {health(target)} <small>按最近 10 次有效机会计算</small>
        </dd>
      </dl>
      <details>
        <summary>查看元素指纹</summary>
        <pre>{JSON.stringify(fp, null, 2)}</pre>
      </details>
      {target.report && <AnalysisCard advice={target.report} />}
      <div className="line">
        <h3>采集时的页面</h3>
        <Button size="small" onClick={view}>
          打开页面快照
        </Button>
      </div>
      <Images snapshot={target.snapshot} />
      <div className="actions">
        <Button
          icon={<FlaskConical size={15} />}
          data-testid="sample-target"
          loading={pending}
          onClick={() =>
            perform(async () => {
              await api('/targets/' + target.id + '/sample', 'POST', {})
              await reload()
            }, '已保存到测试实验室')
          }
        >
          保存为测试用例
        </Button>
        <Button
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
        <Button
          type="primary"
          onClick={() => {
            close()
            void switchTo('healing', {}, target)
          }}
        >
          AI 自愈
        </Button>
      </div>
    </Sheet>
  )
}
