import { useEffect, useMemo, useState } from 'react'
import { Button, Input, Segmented, Select, Table } from 'antd'
import { ArrowLeft, BookOpenCheck, ChevronRight, CircleCheck, CircleX, Clock3, History, ListChecks, MousePointer2, Play, RotateCw, Search, X } from 'lucide-react'
import { api, fault, hideView, invoke, standalone } from './bridge'
import { Viewport } from './Studio'
import { Heading, Sheet, useAction, useStudio } from './shared'
import { compare, label, summarize, time } from './model'
import type { Fixture, Sample, TestResult } from './model'

type Entry = { id: string; title: string; at: number | string; results: TestResult[] }
type Suite = { id: string; createdAt?: string; cases: Sample[]; results: (TestResult & { caseId: string })[] }
type Case = { id: string; name: string; description?: string; expected: string[]; group?: string; version?: number }
const versionLabel = (v: Sample) => 'V' + v.version
function asSnapshot(v: Sample) {
  if (!v.snapshot) throw Error('本机快照已失效，请重新保存现场')
  return 'tree' in v.snapshot ? v.snapshot : { tree: v.snapshot, truncated: false }
}
function Expected({ values }: { values: string[] }) {
  const [expanded, expand] = useState(false)
  return <div className="keys">{(expanded ? values : values.slice(0, 18)).map((v, i) => <code key={i}>{v}</code>)}
    {!values.length && <span>空集合</span>}
    {values.length > 18 && <button className="link" onClick={() => expand(!expanded)}>{expanded ? '收起' : '全部 ' + values.length + ' 项'}</button>}
  </div>
}
function CaseStatus({ row }: { row: TestResult }) {
  if (!row.actual) return <small>未执行</small>
  return <span className={'state ' + (row.passed ? 'good' : 'bad')}>{row.passed ? <CircleCheck size={14}/> : <CircleX size={14}/>}{row.passed ? '通过' : '未通过'}</span>
}
function Details({ result }: { result: TestResult }) {
  const original = result.raw && compare(result.expected, result.raw.actual)
  const final = compare(result.expected, result.actual)
  return <>
    <div className="line"><strong>{result.name}</strong><CaseStatus row={result}/></div>
    {result.reason && <p className="muted wrap">{label(result.reason)}</p>}
    <h3>独立预期 · {result.expected.length}</h3><Expected values={result.expected}/>
    {original && <><Heading extra={<small>{result.raw!.durationMs.toFixed(1)} ms</small>}>原始 CSS · {original.correct.length} 正确 / {original.extra.length} 误选 / {original.missing.length} 漏选</Heading>
      <Expected values={result.raw!.actual || []}/></>}
    {final && <><Heading extra={<small>{result.durationMs.toFixed(1)} ms</small>}>{label(result.source)} · {label(result.decision)}</Heading>
      <h3 className="good">正确命中 · {final.correct.length}</h3><Expected values={final.correct}/>
      {!!final.extra.length && <><h3 className="bad">误命中 · {final.extra.length}</h3><Expected values={final.extra}/></>}
      {!!final.missing.length && <><h3 className="warn">漏命中 · {final.missing.length}</h3><Expected values={final.missing}/></>}
    </>}
  </>
}
function Report({ rows, detail }: { rows: TestResult[]; detail: (row: TestResult) => void }) {
  const stats = summarize(rows)
  const raw = summarize(rows.flatMap(r => r.raw ? [{ ...r, ...r.raw, passed: undefined }] : []))
  const local = summarize(rows.filter(r => r.source === 'local'))
  return <section className="report">
    <div className="line"><h2><ListChecks size={18}/>判定报告</h2>
      <span className="muted">{stats.passed} 通过 · {stats.tested - stats.passed} 未通过 · {rows.length - stats.tested} 未执行</span></div>
    <div className="stats">{[
      ['对象完全一致', stats.tested ? (100 * stats.accurate / stats.tested).toFixed(1) + '%' : '—'],
      ['准确用例 / 参测', stats.accurate + ' / ' + stats.tested], ['误命中', stats.extra], ['漏命中', stats.missing],
      ['验证耗时', stats.duration.toFixed(1) + ' ms'],
    ].map(([name, value]) => <div key={name}><small>{name}</small><strong>{value}</strong></div>)}</div>
    <p className="muted">原始 CSS 准确 {raw.accurate}/{raw.tested}　·　L1 还原准确 {local.accurate}/{local.tested}　·　L2 未执行，修复验证见回放记录</p>
    <Table<TestResult> rowKey="id" dataSource={rows} pagination={rows.length > 15 ? { pageSize: 15, showSizeChanger: false } : false}
      size="small" scroll={{ x: 610 }} columns={[
        { title: '用例', dataIndex: 'name', render: (_, row) => <button className="link" onClick={() => detail(row)}>{row.name}</button> },
        { title: '判定', width: 88, render: (_, row) => <CaseStatus row={row}/> },
        { title: '来源', width: 102, render: (_, row) => label(row.source) },
        { title: '正确 / 误 / 漏', width: 117, render: (_, row) => {
          const diff = compare(row.expected, row.actual)
          return diff ? diff.correct.length + ' / ' + diff.extra.length + ' / ' + diff.missing.length : '—'
        } },
        { title: '耗时', width: 95, render: (_, row) => row.actual ? row.durationMs.toFixed(1) + ' ms' : '—' },
        { title: '', width: 45, render: (_, row) => <Button size="small" type="text" aria-label="查看判定详情" onClick={() => detail(row)} icon={<ChevronRight size={15}/>}/> },
      ]}/>
  </section>
}

export function CaseLab({ lock }: { lock: (on: boolean) => void }) {
  const { switchTo } = useStudio()
  const { pending, perform } = useAction()
  const [fixtures, setFixtures] = useState<Fixture[]>([])
  const [samples, setSamples] = useState<Sample[]>([])
  const [source, setSource] = useState<'fixture' | 'snapshot'>('fixture')
  const [keyword, filter] = useState('')
  const [id, choose] = useState('')
  const [versions, cache] = useState<Sample[]>([])
  const [version, changeVersion] = useState(0)
  const [entry, show] = useState<Entry>()
  const [history, setHistory] = useState<Entry[]>([])
  const [detail, showDetail] = useState<TestResult>()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [view, preview] = useState(false)
  const [error, setError] = useState('')
  const [phase, setPhase] = useState('')
  const builtin = source === 'fixture'
  const list = useMemo<Case[]>(() => (builtin ? fixtures : samples.filter(s => s.source === 'snapshot'))
    .filter(c => c.name.includes(keyword) || c.description?.includes(keyword)), [fixtures, samples, builtin, keyword])
  const selected = list.find(c => c.id === id) || list[0]
  const current = versions.find(v => v.version === version) || versions[versions.length - 1]
  useEffect(() => {
    lock(pending || view)
    return () => lock(false)
  }, [pending, view, lock])
  useEffect(() => {
    invoke<Fixture[]>('testing.list').then(setFixtures).catch(e => setError(fault(e)))
    api<Sample[]>('/cases').then(setSamples).catch(e => setError(fault(e)))
    api<Suite[]>('/suites').then(suites => setHistory(entries => [
      ...entries,
      ...suites.map(s => ({ id: s.id, at: s.createdAt || '', title: '历史批次', results: [] })),
    ])).catch(e => setError(fault(e)))
  }, [])
  useEffect(() => {
    cache([])
    changeVersion(0)
    if (builtin || !selected) return
    let active = true
    api<Sample>('/cases/' + selected.id).then(data => {
      if (active) cache((data.versions || [data]).slice().sort((a, b) => a.version - b.version))
    }).catch(e => { if (active) setError(fault(e)) })
    return () => { active = false }
  }, [selected?.id, builtin])
  async function persist(results: TestResult[], all: boolean) {
    const registered = samples.slice()
    const ids: string[] = []
    for (const row of results) {
      let key = row.id
      if (builtin) {
        const src = fixtures.find(c => c.id === row.id)!
        let found = registered.find(c => c.source === 'fixture' && c.fixture === row.id)
        if (!found) {
          found = await api<Sample>('/cases', 'POST', { name: src.name, description: src.description, fixture: src.id, source: 'fixture', expected: src.expected,
            ...(src.id === 'deleted' ? { expectedDecision: 'mismatch' } : {}) })
          registered.push(found)
          setSamples(registered.slice())
        }
        key = found.id
      }
      ids.push(key)
    }
    const versions = !builtin && !all && current ? { [ids[0]]: current.version } : undefined
    const suite = await api<Suite>('/suites', 'POST', { caseIds: ids, versions })
    for (const [i, r] of results.entries()) {
      await api('/suites/' + suite.id + '/results', 'POST', {
        caseId: ids[i], actual: r.actual, durationMs: r.durationMs, stage: r.source || 'none',
        reason: r.reason, decision: r.decision, raw: r.raw,
      })
    }
    return suite.id
  }
  async function run(all: boolean) {
    if (!selected) return
    const batch = all ? list : [selected]
    setPhase('正在核对 ' + batch.length + ' 个用例')
    setError('')
    try {
      const results: TestResult[] = []
      for (const [i, item] of batch.entries()) {
        setPhase('验证 ' + (i + 1) + '/' + batch.length + ' · ' + item.name)
        let expected = item.expected
        let name = item.name
        try {
          let row: TestResult
          if (builtin) {
            ;[row] = await invoke<TestResult[]>('testing.run', { caseIds: [item.id] })
          } else {
            const snapshot = await api<Sample>('/cases/' + item.id)
            const base = snapshot.versions?.find(v => v.version === 1) || snapshot
            const page = all ? snapshot : current
            if (!page || !base.fingerprint) throw Error('缺少基准指纹或指定的现场版本')
            expected = page.expected
            name += ' · ' + versionLabel(page)
            row = await invoke<TestResult>('testing.run', { snapshot: asSnapshot(page), fingerprint: base.fingerprint })
          }
          const diff = compare(expected, row.actual)
          const passed = !!diff?.exact && (builtin ? !!row.passed : ['matched', 'empty'].includes(row.decision || ''))
          results.push({ ...row, id: item.id, expected, name, passed })
        } catch (e) {
          results.push({ id: item.id, name, expected, durationMs: 0, actual: null, passed: false, reason: fault(e) })
        }
      }
      setPhase('保存判定记录')
      let key = crypto.randomUUID() as string
      try { key = await persist(results, all) }
      catch (e) { setError('结果可查看，历史未完整保存。' + fault(e)) }
      const row = { id: key, title: all ? (builtin ? '内置交互' : '现场快照') + ' · ' + results.length + ' 条' : results[0].name!, results, at: Date.now() }
      setHistory(old => [row, ...old])
      show(row)
    } finally { setPhase('') }
  }
  async function loadHistory(item: Entry) {
    if (item.results.length) show(item)
    else {
      const suite = await api<Suite>('/suites/' + item.id)
      const results = suite.cases.map(c => {
        const r = suite.results.find(result => result.caseId === (c.caseId || c.id))
        const expected = c.expected || []
        const actual = r?.actual || null
        return { ...r, id: c.id || c.caseId!, name: c.name, expected, actual,
          passed: r?.passed ?? !!compare(expected, actual)?.exact, durationMs: r?.durationMs || 0, source: r?.source || r?.stage }
      })
      show({ ...item, results })
    }
    setHistoryOpen(false)
  }
  if (view && selected) return <section className="lab-fixture">
    <header className="line"><h2>{selected.name} · 交互模拟</h2><div className="actions">
      <Button icon={<RotateCw size={15}/>} onClick={() => perform(() => invoke('testing.open', { fixture: selected.id }))}>复位</Button>
      <Button type="primary" icon={<ArrowLeft size={15}/>} onClick={() => perform(async () => {
        await hideView(); await invoke('testing.close'); preview(false)
      })}>返回用例集</Button>
    </div></header><Viewport/>
  </section>
  return <div className="lab">
    <aside className="lab-nav">
      <h2><BookOpenCheck size={18}/>测试用例集</h2>
      <Segmented block options={[{ value: 'fixture', label: '内置交互' }, { value: 'snapshot', label: '现场快照' }]}
        disabled={pending} value={source} onChange={v => { setSource(v as typeof source); choose(''); filter(''); show(undefined) }}/>
      <Input placeholder="搜索用例" aria-label="搜索用例" prefix={<Search size={15}/>} value={keyword} disabled={pending} onChange={e => filter(e.target.value)} allowClear/>
      <div className="lab-list">{list.map((item, i) => <button key={item.id} aria-pressed={selected?.id === item.id} disabled={pending}
        onClick={() => { choose(item.id); show(undefined) }}><small>{String(i + 1).padStart(2, '0')}</small>
        <div><strong>{item.name}</strong><p>{item.description || (item.version && '现场版本 V' + item.version)}</p></div><ChevronRight size={14}/>
      </button>)}{!list.length && <p className="muted">暂无符合条件的用例</p>}</div>
      <Button icon={<History size={15}/>} disabled={!history.length || pending} onClick={() => setHistoryOpen(true)}>运行记录 · {history.length}</Button>
    </aside>
    <main className="lab-content">
      <div className="line lab-toolbar"><div><small>{builtin ? '内置交互' : '现场快照'} / {list.length} 个用例</small>
        <h2>{entry?.title || selected?.name || '现场用例'}</h2></div>
        <div className="actions">
          {entry && <Button icon={<X size={14}/>} onClick={() => show(undefined)} disabled={pending}>收起报告</Button>}
          <Button disabled={!list.length || pending || !builtin && !current} icon={<ListChecks size={16}/>} onClick={() => perform(() => run(true))}>批量运行</Button>
          <Button type="primary" loading={pending} disabled={!selected || !builtin && !current} icon={<Play size={15}/>} onClick={() => perform(() => run(false))}>运行当前用例</Button>
        </div>
      </div>
      {error && <div className="note caution">{error}</div>}
      {phase && <div className="note"><Clock3 size={16}/>{phase}</div>}
      {entry ? <><p className="muted">运行时间 · {time(entry.at)}</p><Report rows={entry.results} detail={showDetail}/></> :
        selected ? <div className="case-detail">
          <Heading extra={builtin && !standalone && <Button icon={<MousePointer2 size={15}/>} disabled={pending} onClick={() => perform(async () => {
            await invoke('testing.open', { fixture: selected.id }); preview(true)
          })}>打开模拟页</Button>}>验证目标</Heading>
          <p>{!builtin && current?.description || selected.description || selected.name}</p>
          {!builtin && current && <><div className="line"><strong>基准指纹 V1</strong>
            <Select aria-label="现场版本" disabled={pending} value={current.version} onChange={changeVersion}
              options={versions.map(s => ({ label: '现场 ' + versionLabel(s), value: s.version }))}/></div>
            <p className="muted">{versions[0]?.fingerprint?.intent}</p>
            <details><summary>核对基准指纹与当前现场</summary><pre>{JSON.stringify({ base: versions[0]?.fingerprint, sample: current.snapshot }, null, 2)}</pre></details>
          </>}
          <Heading>独立预期对象</Heading><Expected values={builtin ? selected.expected : current?.expected || []}/>
          <p className="muted">未列入的对象均应排除。对照业务标识逐项核对，多次命中同一对象也算误命中。</p>
          <div className="note">{builtin ? '独立载入模拟页，分别记录原始 CSS 和完整指纹的结果。' :
            '只核对本机保存的静态局部结构。网络、页面脚本、跨层上下文和交互不可复现，批量运行使用每条用例的最新版。'}</div>
          <button className="link" disabled={pending} onClick={() => switchTo('browse')}>去浏览与采集<ChevronRight size={14}/></button>
        </div> : <div className="empty"><BookOpenCheck size={32}/><h3>没有可运行的用例</h3>
          <p>{keyword ? '请调整搜索条件。' : '在浏览与采集的指纹库中「保存现场」，标注应命中的对象。'}</p>
          <Button onClick={() => switchTo('browse')}>去浏览与采集</Button></div>}
    </main>
    {detail && <Sheet title="对象判定详情" close={() => showDetail(undefined)}><Details result={detail}/></Sheet>}
    {historyOpen && <Sheet title="运行记录" close={() => setHistoryOpen(false)}>
      {history.map(item => <button className="record" key={item.id} onClick={() => perform(() => loadHistory(item))}>
        <div><strong>{item.title}</strong><small>{time(item.at)}</small></div>
        {item.results.length > 0 && <span>{summarize(item.results).passed}/{item.results.length} 通过</span>}<ChevronRight size={14}/>
      </button>)}
    </Sheet>}
  </div>
}
