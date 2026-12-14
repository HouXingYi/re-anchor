import { Button, Input, Checkbox } from 'antd'
import { Sparkles } from 'lucide-react'
import type { Task, Run } from '../contracts'
import { canPublish } from '../capture/evidence'
import { label } from '../presentation'
import { useStudio } from '../shared/hooks'
import { Heading, Mode } from '../shared/components'

import { repairTarget } from './repair'
import { useRepair, type RepairTarget } from './useRepair'

export function RepairEditor({
  run,
  task,
  refresh,
}: {
  run: Run
  task: Task
  refresh: () => void
}) {
  const { switchTo } = useStudio()
  const target = repairTarget(run, task)
  if (!target) {
    return (
      <section className="unit">
        <Heading>需人工核对</Heading>
        <p className="muted">
          无法确认是定位条件变化。请先检查登录、页面状态与业务对象，必要时重新录制。
        </p>
        <button className="link" onClick={() => switchTo('browse')}>
          返回浏览与采集
        </button>
      </section>
    )
  }

  return <RepairForm run={run} target={target} refresh={refresh} />
}

function RepairForm({
  run,
  target,
  refresh,
}: {
  run: Run
  target: RepairTarget
  refresh: () => void
}) {
  const { mode, busy } = useStudio()
  const { fingerprint } = target
  const {
    reviewed,
    toggleReview,
    pending,
    feedback,
    setFeedback,
    suggestion,
    ranked,
    selected,
    selectCandidate,
    editSelector,
    css,
    proof,
    changed,
    analyze,
    preview,
    submit,
  } = useRepair(run, target, refresh)
  return (
    <section className="unit">
      <Heading extra={<Mode value={suggestion?.mode || mode} />}>L2 辅助修复</Heading>
      <p>
        {run.targetChecked ? '最终目标' : '第 ' + run.stepNo + ' 步'} · {fingerprint.intent}
      </p>
      <p className="muted">
        原条件 · <code>{fingerprint.target.css.join(', ')}</code>
      </p>
      <Checkbox
        checked={reviewed}
        disabled={pending}
        onChange={(e) => toggleReview(e.target.checked)}
      >
        已核实页面就绪、原对象仍在，且本地还原失败
      </Checkbox>
      {reviewed && (
        <>
          <Input.TextArea
            aria-label="修复说明"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            maxLength={360}
            autoSize={{ minRows: 2 }}
            placeholder="补充变更信息，不要填写网址或敏感内容"
          />
          <Button
            loading={pending}
            icon={<Sparkles size={15} />}
            disabled={busy || !ranked.length}
            onClick={analyze}
          >
            {suggestion ? '继续分析' : '分析本地候选'}
          </Button>
          {suggestion?.question && <p>{suggestion.question}</p>}
          {ranked.map((item) => {
            const ai = item.recommendation
            return (
              <button
                key={item.index}
                className="candidate"
                aria-pressed={item.index === selected}
                onClick={() => selectCandidate(item.index)}
              >
                <strong>
                  {item.name}
                  {ai && ' · 推荐'}
                </strong>
                <code>{item.css}</code>
                <small>{ai?.explanation || item.explanation}</small>
              </button>
            )
          })}
          <Input.TextArea
            className="code"
            placeholder="手动填写新 CSS，保留意图、范围及排除条件"
            value={css}
            onChange={(e) => editSelector(e.target.value)}
          />
          {proof && (
            <div className={'note ' + (canPublish(proof) ? 'positive' : 'caution')}>
              {label(proof.decision)} · 命中 {proof.count} 项 ·{' '}
              {proof.items?.slice(0, 6).join('、')}
            </div>
          )}
          <div className="actions equal">
            <Button disabled={busy || !changed || pending} onClick={preview}>
              高亮预览
            </Button>
            <Button
              type="primary"
              loading={pending}
              disabled={busy || !changed || !canPublish(proof)}
              onClick={submit}
            >
              提交待验证
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
