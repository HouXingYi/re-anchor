import { useEffect, useRef, useState } from 'react'
import { Button, Checkbox, Input, Select } from 'antd'
import { ChevronRight, CircleDot, Copy, Fingerprint as FingerprintIcon, Focus, History, Layers, MousePointerClick, Scan, Shield, Sparkles, Square, SquareDashedMousePointer } from 'lucide-react'
import { api, ask, clipboard, fault, invoke } from './bridge'
import { Bundle, Heading, Mode, Sheet, Steps, Success, TaskPicker, useAction, useStudio, useWire } from './shared'
import { candidatePlan, canPublish, label, localCandidates, maskText, sameEvidence, scopeLabels } from './model'
import type { AIResult, Candidate, Evidence, Fingerprint, Pick, Sample, Scope, Snapshot, SnapshotNode, Step, Task } from './model'

type Phase = 'idle' | 'record' | 'pick'
type Dialog = 'publish' | 'bundle' | 'snapshot' | null
interface Draft { options: Candidate[]; selected: number; css: string }
function sampleKeys(node: SnapshotNode, key: string | undefined): string[] {
  const results = new Set<string>()
  function scan(n: SnapshotNode) {
    const value = key && n.attrs?.[key]
    if (value) results.add(value)
    n.children?.forEach(scan)
  }
  scan(node)
  return [...results]
}
function SaveSample({ task, close }: { task: Task; close: () => void }) {
  const { perform, pending } = useAction()
  const [name, setName] = useState(task.name)
  const [description, setDescription] = useState('')
  const [expected, setExpected] = useState<string[]>([])
  const [groups, setGroups] = useState<Sample[]>([])
  const [id, setId] = useState('')
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [error, setError] = useState('')
  const group = groups.find(g => g.id === id)
  useEffect(() => {
    Promise.all([invoke<Snapshot>('capture.snapshot', { fingerprint: task.fingerprint }), api<Sample[]>('/cases')])
      .then(([data, list]) => { setSnapshot(data); setGroups(list.filter(s => s.source === 'snapshot')) })
      .catch(e => setError(fault(e)))
  }, [task])
  const units = snapshot ? sampleKeys(snapshot.tree, task.fingerprint.units?.unitKey) : []
  return <Sheet title="保存局部现场" close={close} locked={pending}>
    {error ? <div className="note caution">{error}</div> : !snapshot ? <p>正在读取局部结构…</p> : <>
      <div className={'note ' + (snapshot.truncated ? 'caution' : '')}>{snapshot.count} 个节点 · {snapshot.truncated ? '内容已截断，请缩小范围后重试' : '仅在本机核对静态结构，不运行原网页脚本'}</div>
      <label>保存到<Select className="full" value={id} onChange={setId} options={[
        { label: '新建现场用例', value: '' }, ...groups.map(s => ({ label: s.name + ' · V' + s.version, value: s.id }))
      ]}/></label>
      {!group && <label>用例名称<Input value={name} maxLength={80} onChange={e => setName(e.target.value)}/></label>}
      <label>问题描述<Input value={description} placeholder="例如，订单换行后打开了相邻记录" maxLength={500} onChange={e => setDescription(e.target.value)}/></label>
      <label>独立标注预期对象<Select mode="tags" className="full" placeholder="输入业务标识并按回车" tokenSeparators={[',', '，']}
        value={expected} onChange={setExpected} options={units.map(value => ({ value }))}/></label>
      <p className="muted">填写应命中的业务标识。未列入的对象视为应排除。保存前请核对样本中没有敏感信息。</p>
      <details><summary>检查脱敏结构</summary><pre>{JSON.stringify(snapshot.tree, null, 2)}</pre></details>
      <Button block type="primary" disabled={snapshot.truncated || !expected.length || !(group || name.trim())}
        loading={pending} onClick={() => perform(async () => {
          const actual = await invoke<Evidence>('matcher.preview', { fingerprint: task.fingerprint })
          await api(group ? '/cases/' + id + '/versions' : '/cases', 'POST', {
            name: group?.name || name, expectedVersion: group?.version, description, expected, source: 'snapshot',
            snapshot, fingerprint: task.fingerprint, actual: actual.items || [], steps: task.steps,
          })
          close()
        }, '已保存至测试用例集')}>{group ? '追加现场版本' : '保存至测试用例集'}</Button>
    </>}
  </Sheet>
}

export function Capture({ lock, page }: { lock: (locked: boolean) => void; page: { url: string; loading?: boolean } }) {
  const { task, env, reload, switchTo, workspace, mode } = useStudio()
  const { perform, pending, message } = useAction()
  const [phase, setPhase] = useState<Phase>('idle')
  const [steps, setSteps] = useState<Step[]>([])
  const [startUrl, setStart] = useState('')
  const [pick, setPick] = useState<Pick>()
  const [intent, setIntent] = useState('')
  const [feedback, setFeedback] = useState('')
  const [custom, setCustom] = useState<Fingerprint>()
  const [history, log] = useState<string[]>([])
  const [original, setOriginal] = useState('')
  const [scope, setScope] = useState<Scope>()
  const [suggestion, setSuggestion] = useState<AIResult>()
  const [thinking, setThinking] = useState(false)
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState<Draft>()
  const [report, setReport] = useState<Evidence>()
  const [problem, setProblem] = useState('')
  const [dialog, setDialog] = useState<Dialog>(null)
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<Task>()
  const [confirmed, setConfirmed] = useState(false)
  const [shield, setShield] = useState(false)
  const [shieldReport, setShieldReport] = useState<Evidence>()
  const [warning, setWarning] = useState('')
  const [raw, setRaw] = useState(false)
  const [counts, setCounts] = useState<Record<number, number>>({})
  const ticket = useRef(0)
  const agent = useRef<AbortController | null>(null)
  const scopes = pick ? [...new Set([pick.fingerprint.target.cardinality, ...pick.candidates.map(c => c.fingerprint.target.cardinality)])] : []
  const plan = draft?.options[draft.selected]
  const fp = draft && plan ? { ...plan.fingerprint, target: { ...plan.fingerprint.target, css: [draft.css.trim()] } } : undefined
  const recording = phase !== 'idle'
  const picking = phase === 'pick'

  function clearReport() {
    ticket.current++
    setReport(undefined)
    setProblem('')
    setConfirmed(false)
  }
  function stopAgent() {
    agent.current?.abort()
    setThinking(false)
  }
  function reset() {
    stopAgent()
    clearReport()
    setSteps([])
    setPick(undefined)
    setSuggestion(undefined)
    setDraft(undefined)
    setNotice('')
    setOriginal('')
    setEditing(undefined)
    setFeedback('')
    setWarning('')
    setRaw(false)
    setCounts({})
    setCustom(undefined)
    log([])
    setIntent('')
    setScope(undefined)
  }
  useEffect(() => {
    lock(recording || pending)
    return () => lock(false)
  }, [recording, pending, lock])
  useEffect(() => () => { agent.current?.abort(); ticket.current++ }, [])
  useEffect(() => {
    clearReport()
    setCounts({})
    if (workspace !== 'browse') {
      stopAgent()
      if (shield) setShield(false)
    }
  }, [page.url, page.loading, workspace])
  useEffect(() => {
    if (!shield) setShieldReport(undefined)
  }, [shield])
  useEffect(() => {
    if (shield) {
      void invoke('matcher.block', { fingerprint: task?.fingerprint, enabled: false }).catch(() => {})
      setShield(false)
    }
  }, [task?.id, task?.activeRev])

  async function analyze(value: Pick, text: string, selected?: Scope) {
    stopAgent()
    const controller = new AbortController()
    agent.current = controller
    setThinking(true)
    setNotice('')
    const candidates = value.candidates.map((c, i) => ({
      ref: 'c' + i, name: maskText(c.name), cardinality: c.fingerprint.target.cardinality,
    }))
    try {
      const next = await ask('suggestIntent', {
        intent: maskText(text), hasPeers: candidates.some(c => c.cardinality === 'onePerUnit'),
        ...(feedback.trim() && { feedback: maskText(feedback) }),
        ...(selected ? { scope: selected } : {}),
      }, controller.signal, undefined, suggestion)
      if (!controller.signal.aborted) {
        setSuggestion(next)
        if (next.intent && !text) setIntent(next.intent)
      }
    } catch (e) {
      if (!controller.signal.aborted) setNotice('建议暂不可用，可直接选择范围并编辑意图。' + fault(e))
    } finally { if (!controller.signal.aborted) setThinking(false) }
  }
  useWire<Step>('capture.step', step => {
    if (phase !== 'idle') setSteps(prev => [...prev, step])
  })
  useWire('capture.cancelled', () => { if (picking) setPhase('record') })
  useWire<{ reason: string }>('capture.error', data => {
    setWarning(label(data.reason) + (picking ? '，请重新点选。' : '，该操作未录入路径。'))
  })
  useWire<Evidence>('matcher.changed', setShieldReport)
  useWire('matcher.blocked', () => { void message.info('已拦截目标操作') })
  useWire<Pick>('capture.picked', value => {
    if (workspace !== 'browse') return
    value = { ...value, candidates: value.candidates?.length ? value.candidates : [{ name: '目标元素', fingerprint: value.fingerprint }] }
    setPhase('idle')
    setWarning('')
    setPick(value)
    setIntent(value.intent)
    if (new Set(value.candidates.map(c => c.fingerprint.target.cardinality)).size === 1) setScope(value.fingerprint.target.cardinality)
    void analyze(value, value.intent)
  })
  useWire('matcher.stale', () => {
    if (!draft || workspace !== 'browse') return
    clearReport()
    setProblem('页面内容已改变，请重新预览。')
    if (dialog === 'publish') setDialog(null)
  })
  async function preview() {
    if (!fp || !draft?.css.trim()) return
    const seq = ++ticket.current
    try {
      const evidence = await invoke<Evidence>('matcher.preview', { fingerprint: fp, cssOnly: raw })
      if (seq === ticket.current) {
        setReport(evidence)
        setProblem('')
        if (!raw && draft.css === plan?.fingerprint.target.css[0]) setCounts(prev => ({ ...prev, [draft.selected]: evidence.count }))
      }
    } catch (e) {
      if (seq === ticket.current) { setReport(undefined); setProblem(fault(e)) }
    }
  }
  useEffect(() => {
    if (!draft || workspace !== 'browse') return
    clearReport()
    void invoke('matcher.clear').catch(() => {})
    const timer = window.setTimeout(preview, 320)
    return () => { clearTimeout(timer); ticket.current++ }
  }, [draft, workspace, raw])
  function adjust(text: string, chosen?: Scope) {
    stopAgent()
    clearReport()
    setNotice('')
    if (draft && fp && draft.css.trim()) setCustom(fp)
    setDraft(undefined)
    setRaw(false)
    setIntent(text)
    setScope(chosen)
    void invoke('matcher.clear').catch(() => {})
  }
  async function compile() {
    if (!pick || !intent.trim() || !scope) return
    if (!original) setOriginal(intent.trim())
    stopAgent()
    const controller = new AbortController()
    agent.current = controller
    setThinking(true)
    setNotice('')
    const pool = localCandidates(pick, draft?.css.trim() ? fp : custom)
    const features = pool.map((c, i) => {
      const f = c.fingerprint
      const traits = f.target.signals?.map(s => s.kind).join('、') || '无'
      return 'c' + i + ' · 身份条件' + (f.identity ? '有' : '无') + ' · 线索类型 ' + traits +
        ' · 排除条件 ' + (f.target.exclude?.length || 0)
    })
    if (report) features.push('上轮结果 ' + report.decision + ' · 命中 ' + report.count + ' · 漏选 ' + (report.missingUnits?.length || 0))
    const note = feedback.trim()
    let ai: AIResult | undefined
    try {
      ai = await ask('compileIntent', { intent: maskText(intent), scope, features,
        ...(note && { feedback: maskText(note) }), candidates: pool.map((c, i) => ({
        ref: 'c' + i, name: maskText(c.name), cardinality: c.fingerprint.target.cardinality,
      })) }, controller.signal, undefined, suggestion)
      if (controller.signal.aborted) return
      setSuggestion(ai)
      if (ai.question && ai.job && !ai.candidates?.length) {
        setNotice(ai.question)
        return
      }
      if (!ai.candidates?.length) setNotice('AI 没有推荐方案。以下仅为本地线索，请逐项核对。')
    } catch {
      if (!controller.signal.aborted) setNotice('AI 不可用，改用本地提取的候选。你可以继续编辑 CSS。')
    } finally { if (!controller.signal.aborted) setThinking(false) }
    if (controller.signal.aborted) return
    const options = candidatePlan(pool, scope, intent, ai)
    if (!options.length) return setNotice('当前证据不支持这个范围，请重新点选。')
    if (note) log(old => [...old, note])
    setFeedback('')
    setRaw(false)
    setCounts({})
    clearReport()
    setDraft({ options, selected: 0, css: options[0].fingerprint.target.css[0] })
    setName(editing?.name || intent.trim().slice(0, 30))
  }
  function revise(previous: Task) {
    reset()
    const item = { name: '当前生效版本', fingerprint: previous.fingerprint }
    const saved = { ...item, intent: item.fingerprint.intent, candidates: [item] }
    setEditing(previous)
    setPick(saved)
    setSteps(previous.steps)
    setStart(previous.startUrl)
    setOriginal(saved.intent)
    setIntent(saved.intent)
    setScope(saved.fingerprint.target.cardinality)
    setName(previous.name)
    setDraft({ options: localCandidates(saved), selected: 0, css: saved.fingerprint.target.css[0] })
  }
  async function publish() {
    if (!fp || !report || raw || !confirmed || !canPublish(report)) return
    const fresh = await invoke<Evidence>('matcher.preview', { fingerprint: fp })
    if (!sameEvidence(fresh, report) || !canPublish(fresh)) {
      clearReport()
      setDialog(null)
      await preview()
      throw Error('页面或目标已改变，请核对本次预览后重新保存。')
    }
    const saved = await api<Task>('/tasks/' + (editing?.id || 'new') + '/revisions', 'POST', {
      envId: env.id, name: name.trim(), fingerprint: fp, startUrl, steps, parentRevision: editing?.activeRev ?? null,
      originalIntent: original, clarifications: history, confirmed: true, evidence: {
        decision: report.decision, hitCount: report.count, documentId: report.documentEpoch,
        sdkVersion: fresh.sdkVersion, contextRevision: fresh.contextRevision,
        verification: fresh.verification, missingUnits: fresh.missingUnits, conflicts: fresh.conflicts,
      },
    })
    setDialog(null)
    reset()
    void invoke('matcher.clear').catch(() => {})
    await reload(saved.taskId || saved.id)
  }

  return <>
    <header className="panel-title"><h2><Scan size={19}/>元素采集</h2>
      <span className={'indicator ' + (recording ? 'live' : '')}>{picking ? '正在点选' : recording ? '录制中' : pick ? '已点选' : '就绪'}</span>
    </header>
    <section className="unit">
      <Heading extra={<span className="subtle">{steps.length} 步</span>}>操作路径</Heading>
      {editing && <div className="note">正在修订「{editing.name}」V{editing.activeRev}，保留原操作路径。</div>}
      <div className="actions equal">
        <Button type={recording || pick ? 'default' : 'primary'} disabled={pending || picking} danger={recording}
          icon={recording ? <Square size={14}/> : <CircleDot size={16}/>}
          onClick={() => perform(async () => {
            if (recording) {
              await invoke('capture.stop'); reset(); setPhase('idle')
            } else {
              if (shield) { await invoke('matcher.block', { fingerprint: task?.fingerprint, enabled: false }); setShield(false) }
              await invoke('capture.start', { envId: env.id })
              reset(); setStart(page.url); setPhase('record')
            }
          })}>{recording ? '取消录制' : pick ? '重新录制' : '开始录制'}</Button>
        <Button type={recording ? 'primary' : 'default'} disabled={!recording || pending} icon={<MousePointerClick size={16}/>}
          onClick={() => perform(async () => {
            await invoke(picking ? 'capture.cancel' : 'capture.pick')
            setPhase(picking ? 'record' : 'pick')
          })}>{picking ? '取消点选' : '点选目标'}</Button>
      </div>
      {recording || pick ? <><Steps steps={steps} startUrl={startUrl}/>
        <p className="muted">{picking ? '在左侧页面点选目标。仅标记，不触发操作。' : recording ? '在页面上完成前置操作，目标出现后点「点选目标」。' : '已记录前置操作，复验不会点击目标。'}</p></>
        : <p className="muted">从可复现的起点录制，在目标出现后点选。请先完成业务网站登录。</p>}
      {warning && <p className="note caution" role="alert">{warning}</p>}
    </section>
    <section className="unit">
      <Heading extra={<Mode value={suggestion?.mode || mode}/>}>
        <Sparkles size={15} className="accent"/>匹配意图
      </Heading>
      {!pick ? <div className="empty mini"><SquareDashedMousePointer size={29}/><strong>等待点选元素</strong>
        <p>点选后可明确单个或整组范围，再核对高亮结果。</p></div> :
        !draft ? <>
          {suggestion?.question && <div className="note">{suggestion.question}</div>}
          {scopes.length > 1 && <p className="muted">将来新增的同类项也需要匹配吗？</p>}
          <div className="actions equal">{scopes.map(s => <Button key={s} type={scope === s ? 'primary' : 'default'}
            icon={s === 'one' ? <Focus size={15}/> : <Layers size={15}/>}
            onClick={() => {
              const base = pick.candidates.some(c => c.fingerprint.intent === intent)
              adjust(base ? pick.candidates.find(c => c.fingerprint.target.cardinality === s)?.fingerprint.intent || intent : intent, s)
            }}>
            {s === 'one' ? '仅此对象' : '整组，含新增'}</Button>)}</div>
          {suggestion?.suggestions?.map((text, i) => <button key={i} className="suggestion" onClick={() => adjust(text, scopes.length > 1 ? undefined : scopes[0])}>{text}<ChevronRight size={14}/></button>)}
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} placeholder="描述要匹配的目标和排除范围" aria-label="匹配意图" value={intent}
            maxLength={1000} onChange={e => adjust(e.target.value, scope)}/>
          {suggestion?.job && <Input aria-label="补充意图" placeholder="补充说明，回答上方问题" value={feedback} maxLength={360} onChange={e => setFeedback(e.target.value)}/>}
          <div className="actions">
            <Button loading={thinking} onClick={() => analyze(pick, intent, scope)}><Sparkles size={15}/>继续澄清</Button>
            <Button type="primary" className="flex" disabled={!intent.trim() || !scope || thinking} onClick={compile}>确认意图</Button>
          </div>
          {thinking && <button className="link" onClick={stopAgent}>停止分析，继续手动编辑</button>}
        </> : <div className="block-intent">{intent}<button className="link" onClick={() => adjust(intent, scope)}>修改</button></div>}
      {notice && <p className="muted warn">{notice}</p>}
    </section>
    {draft && plan && fp && <section className="unit">
      <Heading extra={<span className="badge">{scopeLabels[fp.target.cardinality]}</span>}>候选方案</Heading>
      {draft.options.map((c, i) => <button className="candidate" key={i} aria-pressed={draft.selected === i} onClick={() => {
        stopAgent(); clearReport(); setRaw(false); setDraft({ ...draft, selected: i, css: c.fingerprint.target.css[0] })
      }}><div className="line"><strong>{c.name}</strong><small>{counts[i] === undefined ? '点击预览' : '原方案 ' + counts[i] + ' 项'}</small></div>
        <small>{c.explanation || '沿用当前区域、目标特征和排除条件。'}</small></button>)}
      <div className="line"><strong>局部 CSS</strong>
        <button className="link" disabled={!draft.css.trim()} onClick={() => perform(() => clipboard(draft.css), '已复制 CSS')}><Copy size={13}/>复制</button>
      </div>
      <Input.TextArea className="code" aria-label="CSS 选择器" autoSize={{ minRows: 2, maxRows: 7 }} value={draft.css}
        onChange={e => { stopAgent(); clearReport(); setDraft({ ...draft, css: e.target.value }) }}/>
      <p className="muted wrap">范围 · {fp.region?.css || '当前文档'}{fp.units && ' / ' + fp.units.css}。CSS 不含完整身份、排除或跨层条件。</p>
      <Checkbox checked={raw} onChange={e => { clearReport(); setRaw(e.target.checked) }}>只看原始 CSS 命中（不用于发布）</Checkbox>
      <div className="actions">
        <Input className="flex" aria-label="候选反馈" value={feedback} maxLength={360} onChange={e => setFeedback(e.target.value)}
          placeholder="补充误选或漏选情况，不填敏感信息"/>
        <Button disabled={!feedback.trim()} loading={thinking} onClick={compile}>重新分析</Button>
      </div>
      {thinking && <button className="link" onClick={stopAgent}>停止分析</button>}
      {problem && <div role="alert" className="note error">{problem}</div>}
      {report && <div aria-live="polite" className={'note ' + (canPublish(report) ? 'positive' : 'caution')}><div>
        <strong>{raw ? '原始 CSS' : label(report.decision)} · 命中 {report.count} 项</strong>
        <p>原始 CSS {report.rawCount ?? report.verification?.rawCount ?? report.count} 项 · {label(report.source)}</p>
        {!!report.missingUnits?.length && <p>漏选 {report.missingUnits.join('、')}</p>}
        {report.reasonCode && <p>{label(report.reasonCode)}</p>}
        <p>{(report.items || report.labels)?.slice(0, 10).join('、')}</p>
        {!raw && suggestion?.question && <p>{suggestion.question}</p>}</div></div>}
      <div className="actions"><Button disabled={!draft.css.trim()} onClick={preview}>重新预览</Button>
        <Button type="primary" className="flex" disabled={raw || thinking || !canPublish(report)} onClick={() => { setConfirmed(false); setDialog('publish') }}>确认保存指纹</Button></div>
      <button className="link" onClick={() => { reset(); void invoke('matcher.clear').catch(() => {}) }}>放弃本次草稿</button>
    </section>}
    <section className="unit">
      <Heading extra={<span className="subtle">{env.name} · {task ? '已保存' : '暂无任务'}</span>}><FingerprintIcon size={16}/>指纹库</Heading>
      <TaskPicker/>
      {task && <>
        <p className="wrap">{task.fingerprint.intent}</p>
        <div className="actions">
          <Button size="small" icon={<History size={14}/>} onClick={() => setDialog('bundle')}>查看指纹</Button>
          <Button size="small" disabled={recording || pending || !!pick} type={shield ? 'primary' : 'default'} icon={<Shield size={14}/>}
            onClick={() => perform(async () => {
              await invoke('matcher.block', { fingerprint: task.fingerprint, enabled: !shield })
              setShield(!shield)
            })}>{shield ? '关闭屏蔽' : '体验屏蔽'}</Button>
          <Button size="small" disabled={recording || !!pick} onClick={() => setDialog('snapshot')}>保存现场</Button>
          <Button size="small" disabled={recording || !!pick || shield} onClick={() => revise(task)}>修订</Button>
        </div>
        {shield && <Success>实时屏蔽已开启。{shieldReport ? label(shieldReport.decision) + ' · 当前 ' + shieldReport.count + ' 项。' : '等待目标出现。'}可重新展开区域检查。</Success>}
        <button className="link" disabled={recording} onClick={() => switchTo('replay')}>进入回放与自愈<ChevronRight size={14}/></button>
      </>}
    </section>
    {dialog === 'bundle' && task && <Sheet title={task.name + ' · V' + task.activeRev} close={() => setDialog(null)}><Bundle fp={task.fingerprint} task={task}/></Sheet>}
    {dialog === 'snapshot' && task && <SaveSample task={task} close={() => setDialog(null)}/>}
    {dialog === 'publish' && fp && <Sheet title="确认指纹与匹配结果" locked={pending} close={() => setDialog(null)}>
      <label>{editing ? '任务名称' : '新任务名称'}<Input value={name} onChange={e => setName(e.target.value)} maxLength={80}/></label>
      {editing && <div className="note caution">本次发布将更新「{editing.name}」的生效版本，并保留 V{editing.activeRev} 历史记录。</div>}
      <Bundle fp={fp}/>
      <Checkbox checked={confirmed} onChange={e => setConfirmed(e.target.checked)}>我已核对高亮的 {report?.count ?? 0} 个对象，符合上述意图</Checkbox>
      <Button block type="primary" loading={pending} disabled={!confirmed || !name.trim() || !canPublish(report)}
        onClick={() => perform(publish, '已保存至指纹库')}>确认发布 V{(editing?.activeRev || 0) + 1}</Button>
    </Sheet>}
  </>
}
