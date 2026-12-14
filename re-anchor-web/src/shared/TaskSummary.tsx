import { Button, Select } from 'antd'
import {
  ChevronDown,
  ClipboardCopy,
  Fingerprint as FingerprintIcon,
  Route,
  ShieldCheck,
} from 'lucide-react'

import type { Fingerprint, Step, Task } from '../contracts'
import { scopeLabels, riskLabels } from '../presentation'
import { clipboard } from '../bridge'

import { useAction, useStudio } from './hooks'

function stepState(step: number, current?: number) {
  if (current == null) return ''
  if (step < current) return 'done'
  return step === current ? 'current' : ''
}

export function TaskPicker() {
  const { task, tasks, busy, selectTask } = useStudio()
  return (
    <Select
      className="full"
      value={task?.id}
      disabled={busy || !tasks.length}
      placeholder="暂无已保存的指纹"
      aria-label="选择指纹任务"
      optionFilterProp="label"
      showSearch={tasks.length > 6}
      onChange={selectTask}
      options={tasks.map((t) => ({ value: t.id, label: t.name + ' · V' + t.activeRev }))}
    />
  )
}

export function StepList({ steps, active }: { steps: Step[]; active?: number }) {
  return (
    <ol className="step-list">
      {steps.map((step, i) => (
        <li key={i} className={stepState(i + 1, active)}>
          <span>{i + 1}</span>
          <div>{step.intent || step.action}</div>
          {step.risk !== 'read' && (
            <small className="warn">{riskLabels[step.risk || 'unknown']}</small>
          )}
        </li>
      ))}
    </ol>
  )
}

export function Steps({ steps, startUrl }: { steps: Step[]; startUrl: string }) {
  return (
    <details className="steps">
      <summary>
        <Route size={15} />
        操作路径 · {steps.length} 步<ChevronDown size={15} />
      </summary>
      <p className="muted wrap">{startUrl}</p>
      <StepList steps={steps} />
    </details>
  )
}

export function Bundle({ fp, task }: { fp: Fingerprint; task?: Task }) {
  const { perform } = useAction()
  const json = JSON.stringify(fp, null, 2)
  return (
    <>
      <div className="block-intent">
        <FingerprintIcon size={17} />
        {fp.intent}
      </div>
      <dl className="props">
        <dt>页面范围</dt>
        <dd>
          {fp.scope.origin}
          {fp.scope.pathPrefix}
        </dd>
        <dt>定位边界</dt>
        <dd>
          {fp.scope.roots
            ?.map((h) => (h.kind === 'frame' ? 'iframe' : 'Open Shadow'))
            .join(' → ') || '当前主文档'}
        </dd>
        <dt>目标范围</dt>
        <dd>
          {scopeLabels[fp.target.cardinality]}
          {fp.identity && ' · ' + fp.identity.expected}
        </dd>
        {fp.region && (
          <>
            <dt>区域</dt>
            <dd>
              <code>{fp.region.css}</code>
            </dd>
          </>
        )}
        {fp.units && (
          <>
            <dt>重复单元</dt>
            <dd>
              <code>{fp.units.css}</code> {fp.units.unitKey}
            </dd>
          </>
        )}
        <dt>局部 CSS</dt>
        <dd>
          <code>{fp.target.css.join(', ')}</code>
        </dd>
        <dt>匹配线索</dt>
        <dd>
          {fp.target.signals
            ?.map((x) => [x.name || x.kind, x.equals ?? x.css].filter(Boolean).join(' = '))
            .join('、') || '直接定位'}
        </dd>
        <dt>排除依据</dt>
        <dd>
          {fp.target.exclude?.map((x) => x.css || x.kind).join('、') ||
            (fp.units ? '不在目标行内的对象' : '无额外排除条件')}
        </dd>
        <dt>验证依据</dt>
        <dd>
          {fp.verify?.coverage === 'eachUnit'
            ? '每个单元各一个'
            : fp.verify?.coverage === 'specifiedUnit'
              ? '指定单元唯一'
              : '目标特征'}{' '}
          · {fp.verify?.ready === 'regionVisible' ? '区域可见' : '文档可用'}
        </dd>
      </dl>
      {task && <Steps steps={task.steps} startUrl={task.startUrl} />}
      <details>
        <summary>查看完整指纹 JSON</summary>
        <pre>{json}</pre>
      </details>
      <p className="muted">指纹中的页面地址和业务标识可能包含内部信息，复制前请核对。</p>
      <div className="actions">
        <Button
          icon={<ClipboardCopy size={15} />}
          onClick={() => perform(() => clipboard(fp.target.css.join(', ')), '已复制局部 CSS')}
        >
          复制 CSS
        </Button>
        <Button type="primary" onClick={() => perform(() => clipboard(json), '已复制指纹 JSON')}>
          复制指纹 JSON
        </Button>
      </div>
    </>
  )
}

export function EmptyTask() {
  const { switchTo } = useStudio()
  return (
    <div className="empty">
      <ShieldCheck size={35} />
      <h3>还没有可复验的指纹</h3>
      <p>录制操作路径，点选目标并确认匹配结果，再回来复验。</p>
      <Button type="primary" onClick={() => switchTo('browse')}>
        去浏览与采集
      </Button>
    </div>
  )
}
