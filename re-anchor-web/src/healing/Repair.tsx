import { useState, useRef, useEffect } from 'react'
import { ArrowLeft, ExternalLink, ShieldCheck, Sparkles } from 'lucide-react'
import { Button, Input } from 'antd'
import type { Analysis, AnalyzeInput, Candidate, Detail, Evidence, FP } from '../contracts'
import { api, invoke, stopPreview, fault } from '../bridge'
import { useStudio, useAction, useWire } from '../shared/hooks'
import { Mode } from '../shared/components'
import { AppearanceField } from '../shared/Controls'
import { Images } from '../shared/FrozenView'
import { parentOf, testPattern } from '../shared/rules'
import type { ViewState } from '../studio/Browser'
import { preview, captureSnapshot, confirmedSnapshot, tryMask } from '../capture/preview'
import { draftProblem, makeDraft, toFingerprint } from '../capture/plan'
import { AnalysisCard } from './AnalysisCard'

type Proposal = { analysis: Analysis; fingerprint: FP; proof: Evidence; url: string }
export function Repair({ target, page }: { target: Detail; page: ViewState }) {
  const { mode, env, data, switchTo, lock } = useStudio()
  const { perform, pending, message } = useAction()
  const seq = useRef(0)
  const [error, setError] = useState('')
  const [report, setReport] = useState<Analysis>()
  const [answer, respond] = useState('')
  const [proposal, suggest] = useState<Proposal>()
  const [masked, setMasked] = useState(false)
  const [appearance, change] = useState(target.appearance)
  const [thinking, think] = useState(false)
  const [saving, save] = useState(false)
  const [opening, openingPage] = useState(true)
  const { rule, policy } = parentOf(data, target)
  const applies = rule && testPattern(rule.pattern, page.url).matches
  function reset() {
    seq.current++
    think(false)
    setMasked(false)
    suggest(undefined)
    setError('')
    setReport(undefined)
    void stopPreview()
  }
  const open = () => invoke('view.navigate', { envId: env.id, url: target.url })
  useEffect(() => {
    void open()
      .catch((e) => setError(fault(e)))
      .finally(() => openingPage(false))
    return () => {
      seq.current++
      void stopPreview()
    }
  }, [target.id])
  useEffect(() => {
    reset()
  }, [page.url, page.loading])
  useWire('matcher.stale', () => {
    if (proposal) {
      reset()
      setError('目标已改变，请重新分析当前页面。')
    }
  })
  async function analyze() {
    reset()
    const id = seq.current
    think(true)
    let requestId: string | undefined
    const review = (verdict: 'accepted' | 'skipped' | 'rejected', reason: string) => {
      if (requestId) void invoke('ai.review', { id: requestId, verdict, reason }).catch(() => {})
    }
    const skip = () => review('skipped', '页面变化或已停止等待，未应用建议。')
    try {
      const here = new URL(page.url)
      const fingerprint: FP = {
        ...target.fingerprint,
        scope: { ...target.fingerprint.scope, origin: here.origin, pathPrefix: here.pathname },
      }
      const snapshot = await captureSnapshot(fingerprint)
      const local = await invoke<{ candidates: Candidate[] }>('matcher.propose', { fingerprint })
      if (id !== seq.current) return
      const candidates = local.candidates.length
        ? local.candidates
        : [{ name: '原指纹', fingerprint }]
      const body: AnalyzeInput = {
        operation: 'repair',
        intent: answer.trim()
          ? fingerprint.intent + '\n补充说明：' + answer.trim()
          : fingerprint.intent,
        url: page.url,
        snapshot,
        fingerprint,
        candidates: candidates.map(({ name, fingerprint }) => ({ name, fingerprint })),
        before: { snapshot: target.snapshot, fingerprint: target.fingerprint },
      }
      const { traceId, ...analysis } = await api<Analysis & { traceId?: string }>(
        '/analyze',
        'POST',
        body,
      )
      requestId = traceId
      if (id !== seq.current) return skip()
      setReport(analysis)
      if (analysis.question) return review('skipped', '需要用户补充说明。')
      const draft = makeDraft({ intent: fingerprint.intent, fingerprint, candidates }, analysis)
      if (draftProblem(draft)) throw Error(draftProblem(draft))
      const fp = toFingerprint(candidates, { ...draft, intent: fingerprint.intent })
      const proof = await preview(fp)
      if (id !== seq.current) return skip()
      review('accepted', '高亮核对通过，共 ' + proof.count + ' 项。保存仍需确认。')
      suggest({ analysis, fingerprint: fp, proof, url: page.url })
      change(draft.appearance)
    } catch (e) {
      if (id !== seq.current) return skip()
      review('rejected', fault(e))
      setError(fault(e))
    } finally {
      if (id === seq.current) think(false)
    }
  }
  async function approve(p: Proposal) {
    if (p.analysis.question || report?.question) {
      setError('请先补充说明并重新分析，或改为手动重新采集。')
      return
    }
    lock(true)
    save(true)
    try {
      const snapshot = await confirmedSnapshot(p.fingerprint, p.proof, p.url)
      await api('/targets/' + target.id + '/repair', 'POST', {
        revision: target.revision,
        report: p.analysis,
        fingerprint: p.fingerprint,
        url: p.url,
        appearance,
        snapshot,
      })
      reset()
      void message.success('已替换指纹和快照，修复前后已保存为测试用例。')
    } finally {
      save(false)
      lock(false)
    }
    await switchTo('healing')
  }
  const busy = saving || pending
  const recapture = () =>
    switchTo('browse', { policyId: policy?.id, ruleId: rule?.id, replace: target })
  return (
    <>
      <header className="panel-title">
        <button className="link" onClick={() => switchTo('healing')} disabled={busy}>
          <ArrowLeft size={15} />
          自愈待办
        </button>
        <Mode value={mode} />
      </header>
      <section className="unit">
        <h2>{target.name}</h2>
        <p className="muted">
          {policy?.name} / {rule?.name}
        </p>
        <div className="block-intent">{target.fingerprint.intent}</div>
        <details open={!report && !thinking}>
          <summary>上次采集截图</summary>
          <Images snapshot={target.snapshot} />
        </details>
        <div className="line">
          <h3>手动打开目标所在的区域</h3>
          <Button
            type="link"
            size="small"
            icon={<ExternalLink size={14} />}
            disabled={busy || thinking || opening}
            onClick={() => perform(open)}
          >
            打开原网址
          </Button>
        </div>
        <p className="muted">
          需要展开弹窗、切换菜单或搜索时，先在左侧操作。开始后会将新旧页面信息和截图交给 AI 对比。
        </p>
        {!applies && <p className="note caution">当前网址不在该规则范围内。请回到目标页面。</p>}
        {mode === 'off' && (
          <div className="note caution">AI 不可用。请检查本机模型服务和密钥，或直接重新采集。</div>
        )}
        <Button
          type={proposal ? 'default' : 'primary'}
          data-testid="start-heal"
          icon={<Sparkles size={15} />}
          loading={thinking}
          disabled={busy || opening || !applies || page.loading || !mode || mode === 'off'}
          onClick={analyze}
        >
          {thinking ? '正在对比新旧页面…' : report ? '重新分析' : '开始 AI 自愈'}
        </Button>
        {thinking && (
          <button className="link" onClick={reset}>
            停止等待
          </button>
        )}
        {(error || mode === 'off') && (
          <>
            {error && (
              <div role="alert" className="note caution">
                {error} 原指纹仍然保留。
              </div>
            )}
            <Button disabled={busy} onClick={recapture}>
              改为手动重新采集
            </Button>
          </>
        )}
      </section>
      {report && (
        <section className="unit">
          <AnalysisCard advice={report} />
          {report.question && (
            <>
              <p className="note caution">
                AI 需要你补充说明，原指纹保持不变。可以回答问题后重新分析，也可以手动点选目标。
              </p>
              <Input.TextArea
                aria-label="补充说明"
                placeholder="补充目标的文字、位置或含义"
                value={answer}
                onChange={(e) => respond(e.target.value)}
                maxLength={512}
              />
              <Button
                disabled={busy || !answer.trim() || !applies || page.loading || mode === 'off'}
                type="primary"
                onClick={analyze}
              >
                提交说明并重新分析
              </Button>
              <Button disabled={busy} onClick={recapture}>
                手动重新点选
              </Button>
            </>
          )}
          {proposal && !report.question && (
            <>
              <div className="note positive">
                <ShieldCheck size={16} />
                请核对左侧高亮的 {proposal.proof.count} 项是否符合原意。
              </div>
              <details>
                <summary>查看选择器变化</summary>
                <p>原方案</p>
                <pre>{target.fingerprint.target.css.join('\n')}</pre>
                <p>修复方案</p>
                <pre>{proposal.fingerprint.target.css.join('\n')}</pre>
              </details>
              <AppearanceField value={appearance} set={change} />
              <Button
                disabled={busy}
                onClick={() =>
                  perform(async () => {
                    const result = await tryMask(proposal.fingerprint, target.mask, !masked)
                    if (result) suggest({ ...proposal, proof: result })
                    setMasked(!masked)
                  })
                }
              >
                {masked ? '恢复高亮' : '预览屏蔽效果'}
              </Button>
              <small>确认后覆盖当前指纹和快照，修复前后的数据将独立保存在测试实验室。</small>
              <div className="actions sticky-buttons">
                <Button disabled={busy} onClick={reset}>
                  拒绝修复
                </Button>
                <Button
                  type="primary"
                  className="flex"
                  data-testid="approve-heal"
                  loading={saving}
                  disabled={pending || (appearance.kind === 'region' && !appearance.css?.trim())}
                  onClick={() => perform(() => approve(proposal))}
                >
                  确认修复并覆盖
                </Button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  )
}
