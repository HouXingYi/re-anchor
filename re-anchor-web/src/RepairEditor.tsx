import { useEffect, useState } from 'react'
import { Button, Checkbox, Input } from 'antd'
import { Sparkles } from 'lucide-react'
import { api, ask, invoke } from './bridge'
import { Heading, Mode, useAction, useStudio, useWire } from './shared'
import { canPublish, label, maskText, sameEvidence } from './model'
import type { AIResult, Candidate, Evidence, Fingerprint, Run, Task } from './model'

function proposals(fp: Fingerprint) {
  const options: { name: string; css: string; signals?: Fingerprint['target']['signals']; explanation?: string }[] = []
  for (const s of fp.target.signals || []) {
    if (s.kind === 'attribute' && s.name && /^[\w-]+$/.test(s.name) && s.equals && typeof s.equals === 'string')
      options.push({ name: '保留原业务属性', css: '[' + s.name + '="' + CSS.escape(s.equals) + '"]' })
    if (s.kind === 'name' && s.equals) options.push({ name: '沿用可访问名称', css: '[aria-label="' + CSS.escape(s.equals) + '"]' })
    if (s.kind === 'role' && s.equals === 'button' && fp.units) options.push({ name: '逐行核对按钮角色', css: 'button, [role="button"]' })
  }
  return options.filter(item => !fp.target.css.includes(item.css)).slice(0, 8)
}
const blocked = new Set(['AUTH_EXPIRED','OBJECT_MISSING','IDENTITY_UNPROVEN','ROOT_UNAVAILABLE','STEP_NOT_FOUND','AMBIGUOUS',
  'COVERAGE_UNPROVEN','BUDGET_EXCEEDED','SCOPE_UNRESOLVED','TIMEOUT','NOT_READY','INVALID_SELECTOR'])

export function RepairEditor({ run, task, refresh }: { run: Run; task: Task; refresh: () => void }) {
  const { mode, switchTo, busy } = useStudio()
  const { perform, pending } = useAction()
  const [reviewed, review] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [css, setCss] = useState('')
  const [suggestion, suggest] = useState<AIResult>()
  const [proof, setProof] = useState<Evidence>()
  const [selected, select] = useState(-1)
  const [fresh, setFresh] = useState<Candidate[]>([])
  useWire('matcher.stale', () => setProof(undefined))
  useEffect(() => () => { void invoke('matcher.clear').catch(() => {}) }, [])
  const step = run.stepNo ? task.steps[run.stepNo - 1] : undefined
  const fp = run.targetChecked ? task.fingerprint : step?.locator
  const positionKey = run.targetChecked ? 'target' : step?.id
  if (!positionKey || !fp || blocked.has(run.reasonCode || '') || run.observation?.source === 'local' ||
    (run.observation?.decision || run.decision) !== 'mismatch') {
    return <section className="unit"><Heading>需人工核对</Heading>
      <p className="muted">无法确认是定位条件变化。请先检查登录、页面状态与业务对象，必要时重新录制。</p>
      <button className="link" onClick={() => switchTo('browse')}>返回浏览与采集</button>
    </section>
  }
  const options = proposals(fp)
  fresh.forEach((item, i) => options.unshift({
    name: '本页结构候选 ' + (i + 1), explanation: item.explanation, css: item.fingerprint.target.css[0],
    signals: item.fingerprint.target.signals,
  }))
  const manual = { name: '人工修订条件', css: css.trim() }
  if (manual.css && !options.some(c => c.css === manual.css)) options.push(manual)
  const next = { ...fp, target: { ...fp.target, css: [css.trim()], signals: options[selected]?.signals || fp.target.signals } }
  const changed = css.trim().length > 0 && (JSON.stringify(fp.target) !== JSON.stringify(next.target))
  const ranked = options.map((o, i) => ({ ...o, i, rank: suggestion?.candidates?.findIndex(c => c.ref === 'c' + i) ?? -1 }))
    .sort((a, b) => (a.rank < 0 ? 100 : a.rank) - (b.rank < 0 ? 100 : b.rank))
  function change(value: string) {
    setProof(undefined)
    setCss(value)
    void invoke('matcher.clear').catch(() => {})
  }
  return <section className="unit">
    <Heading extra={<Mode value={suggestion?.mode || mode}/>}>L2 辅助修复</Heading>
    <p>{run.targetChecked ? '最终目标' : '第 ' + run.stepNo + ' 步'} · {fp.intent}</p>
    <p className="muted">原条件 · <code>{fp.target.css.join(', ')}</code></p>
    <Checkbox checked={reviewed} disabled={pending} onChange={e => {
      review(e.target.checked)
      change('')
      select(-1)
      suggest(undefined)
      setFresh([])
      if (e.target.checked) void perform(async () => {
        const page = await invoke<{ candidates: Candidate[] }>('matcher.propose', { fingerprint: fp })
        setFresh(page.candidates.slice(0, 3))
      })
    }}>已核实页面就绪、原对象仍在，且本地还原失败</Checkbox>
    {reviewed && <>
      <Input.TextArea aria-label="修复说明" value={feedback} onChange={e => setFeedback(e.target.value)}
        maxLength={360} autoSize={{ minRows: 2 }} placeholder="补充变更信息，不要填写网址或敏感内容"/>
      <Button loading={pending} icon={<Sparkles size={15}/>} disabled={busy || !options.length} onClick={() => perform(async () => {
        const answer = await ask('repair', {
          intent: maskText(fp.intent), scope: fp.target.cardinality, reasonCode: run.reasonCode || 'MISMATCH',
          ...(feedback.trim() && { feedback: maskText(feedback) }),
          features: options.map((o, i) => 'c' + i + ' · ' + (o.signals || fp.target.signals || []).map(s => s.kind).join('、')),
          candidates: options.map((o, i) => ({ ref: 'c' + i, cardinality: fp.target.cardinality, name: o.name })),
        }, undefined, run.runId, suggestion)
        suggest(answer)
      })}>{suggestion ? '继续分析' : '分析本地候选'}</Button>
      {suggestion?.question && <p>{suggestion.question}</p>}
      {ranked.map(item => {
        const ai = suggestion?.candidates?.find(c => c.ref === 'c' + item.i)
        return <button key={item.i} className="candidate" aria-pressed={item.i === selected} onClick={() => {
          select(item.i)
          change(item.css)
        }}>
          <strong>{item.name}{ai && ' · 推荐'}</strong><code>{item.css}</code><small>{ai?.explanation || item.explanation}</small>
        </button>
      })}
      <Input.TextArea className="code" placeholder="手动填写新 CSS，保留意图、范围及排除条件" value={css} onChange={e => change(e.target.value)}/>
      {proof && <div className={'note ' + (canPublish(proof) ? 'positive' : 'caution')}>
        {label(proof.decision)} · 命中 {proof.count} 项 · {proof.items?.slice(0, 6).join('、')}
      </div>}
      <div className="actions equal">
        <Button disabled={busy || !changed || pending} onClick={() => perform(async () => setProof(await invoke<Evidence>('matcher.preview', { fingerprint: next })))}>高亮预览</Button>
        <Button type="primary" loading={pending} disabled={busy || !changed || !canPublish(proof)} onClick={() => perform(async () => {
          const current = await invoke<Evidence>('matcher.preview', { fingerprint: next })
          if (!proof || !canPublish(current) || !sameEvidence(current, proof)) {
            setProof(undefined)
            throw Error('页面已变化，请再次预览')
          }
          await api('/repairs', 'POST', {
            runId: run.runId, positionKey, fingerprint: next, reasonCode: run.reasonCode || 'MISMATCH',
            diff: { before: fp.target.css, after: next.target.css, previousSignals: fp.target.signals, nextSignals: next.target.signals },
            objectExists: true, contextComplete: true, localRecoveryFailed: true,
          })
          refresh()
        })}>提交待验证</Button>
      </div>
    </>}
  </section>
}
