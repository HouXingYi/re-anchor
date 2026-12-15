import { useEffect, useState } from 'react'
import { Button, Popconfirm, Select } from 'antd'
import { ArrowLeft, ChevronRight, FlaskConical, History, Play, Sparkles, Eye } from 'lucide-react'
import type { Fixture, ReportEntry, TestResult, Sample } from '../contracts'
import { api, fault, invoke } from '../bridge'
import { useAction, useStudio } from '../shared/hooks'
import { Sheet } from '../shared/components'
import { FrozenView, Images } from '../shared/FrozenView'
import { Viewport } from '../studio/Viewport'
import { AnalysisCard } from '../healing/AnalysisCard'
import { CandidateTable } from './CandidateTable'
import { label } from '../presentation'
import { runCase, timings, type Entry } from './execution'
import { BlindLab } from './BlindLab'
import { editExpected } from './saveCase'
import { CompareReports } from './Compare'
import { Details, Report } from './Report'

const sourceNames = { fixture: '内置模拟', snapshot: '真实采集', healing: '自愈样本' }
export function CaseLab() {
  const { data, env, lock, reload, mode } = useStudio()
  const { perform, pending, message } = useAction()
  const [builtin, load] = useState<Fixture[]>([])
  const [history, record] = useState<ReportEntry[]>([])
  const [filter, choose] = useState<Entry['source']>('fixture')
  const [id, select] = useState<string>()
  const [entry, showReport] = useState<ReportEntry>()
  const [compare, showHistory] = useState(false)
  const [detail, inspect] = useState<TestResult>()
  const [screen, preview] = useState(false)
  const [sample, inspectSample] = useState<Sample>()
  const [blind, openBlind] = useState(false)
  const [stage, setStage] = useState('')
  const all: Entry[] = [
    ...builtin.map((item) => ({ ...item, source: 'fixture' as const })),
    ...data.cases,
  ]
  const list = all.filter((item) => item.source === filter)
  const current = list.find((item) => item.id === id) || list[0]
  useEffect(() => {
    let active = true
    const notify = (e: unknown) => {
      if (active) void message.error(fault(e))
    }
    invoke<Fixture[]>('testing.list')
      .then((items) => {
        if (active) load(items)
      })
      .catch(notify)
    api<ReportEntry[]>('/reports?envId=' + env.id)
      .then((items) => {
        if (active) record(items)
      })
      .catch(notify)
    return () => {
      active = false
    }
  }, [env.id])
  useEffect(() => {
    lock(pending || screen)
    return () => lock(false)
  }, [pending, screen, lock])
  useEffect(
    () => () => {
      if (screen) void invoke('testing.hide').catch(() => {})
    },
    [screen],
  )
  async function run(items: Entry[], ai = false) {
    const results: TestResult[] = []
    try {
      for (const item of items) {
        setStage(
          (ai ? 'AI 自愈测试' : '本地匹配') +
            ' · ' +
            (results.length + 1) +
            ' / ' +
            items.length +
            ' · ' +
            item.name,
        )
        results.push(await runCase(item, ai))
      }
      const sdkVersion = results.find((r) => !!r.sdkVersion)?.sdkVersion || '未报告'
      const local = { id: 'local', sdkVersion, createdAt: new Date().toISOString(), results }
      showReport(local)
      if (!ai && results.some((r) => r.actual)) {
        const saved = await api<ReportEntry>('/reports', 'POST', {
          envId: env.id,
          sdkVersion,
          results,
        })
        showReport(saved)
        record((prev) => [saved, ...prev])
      }
      if (ai) inspect(results[0])
    } finally {
      setStage('')
    }
  }
  if (blind) return <BlindLab back={() => openBlind(false)} />
  if (screen)
    return (
      <section className="lab-fixture">
        <header className="line">
          <Button onClick={() => preview(false)} icon={<ArrowLeft size={15} />}>
            返回实验室
          </Button>
          <h3>{current?.name}</h3>
          <small>{current?.source === 'fixture' ? '内置场景' : '快照中的预期目标'}</small>
        </header>
        <Viewport />
      </section>
    )
  if (sample?.before && id === ':before')
    return (
      <FrozenView
        title="修复前的页面"
        snapshot={sample.before.snapshot}
        close={() => select(sample.id)}
      />
    )
  const speed = entry && timings(entry.results)
  return (
    <div className="lab">
      <aside className="lab-nav">
        <h2>
          <FlaskConical size={18} />
          测试实验室
        </h2>
        <Button
          data-testid="blind"
          disabled={pending}
          icon={<Sparkles size={15} />}
          onClick={() => openBlind(true)}
        >
          AI 无点选专项 · 12
        </Button>
        <Select
          disabled={pending}
          aria-label="用例来源"
          value={filter}
          onChange={(v) => {
            choose(v)
            select(undefined)
            showReport(undefined)
          }}
          options={Object.entries(sourceNames).map(([value, label]) => ({
            value,
            label: label + ' · ' + all.filter((r) => r.source === value).length,
          }))}
        />
        <div className="lab-list">
          {list.map((item) => (
            <button
              key={item.id}
              disabled={pending}
              aria-pressed={current?.id === item.id}
              onClick={() => {
                select(item.id)
                showReport(undefined)
              }}
            >
              <div>
                {item.name}
                {item.source === 'fixture' && <p>{item.group}</p>}
              </div>
              <ChevronRight size={15} />
            </button>
          ))}
          {!list.length && (
            <small>
              {filter === 'snapshot'
                ? '在目标详情中选择「保存为测试用例」。'
                : '确认 AI 修复后会自动保存新旧快照。'}
            </small>
          )}
        </div>
        <Button
          icon={<History size={15} />}
          disabled={!history.length || pending}
          onClick={() => showHistory(true)}
        >
          运行记录与版本对比
        </Button>
        <Button
          type="primary"
          icon={<Play size={15} />}
          disabled={!all.length || pending}
          data-testid="run-all"
          onClick={() => perform(() => run(all))}
        >
          本地回归 · 全部 {all.length} 项
        </Button>
        <small>批量回归不调用 AI。</small>
      </aside>
      <section className="lab-content">
        {current && (
          <>
            <header className="line lab-toolbar">
              <div className="flex">
                <small>{sourceNames[current.source]}</small>
                <h2>{current.name}</h2>
              </div>
              <div className="actions">
                <Button
                  disabled={pending}
                  icon={<Eye size={15} />}
                  onClick={() =>
                    perform(async () => {
                      await invoke('testing.show', { id: current.id, source: current.source })
                      preview(true)
                    })
                  }
                >
                  {current.source === 'fixture' ? '查看场景' : '预期高亮'}
                </Button>
                <Button
                  disabled={pending}
                  data-testid="run-case"
                  type="primary"
                  icon={<Play size={15} />}
                  onClick={() => perform(() => run([current]))}
                >
                  运行用例
                </Button>
              </div>
            </header>
            {current.source === 'fixture' ? (
              <p>{current.description}</p>
            ) : (
              <div className="actions">
                <Button
                  disabled={pending}
                  onClick={() =>
                    perform(async () => inspectSample(await api<Sample>('/cases/' + current.id)))
                  }
                >
                  指纹与快照
                </Button>
                {current.source === 'snapshot' && (
                  <Button
                    disabled={pending}
                    data-testid="mark-case"
                    onClick={() =>
                      perform(async () => {
                        if (await editExpected(current.id)) {
                          showReport(undefined)
                          await reload()
                          void message.success('测试目标已更新，访问策略保持不变。')
                        }
                      })
                    }
                  >
                    标记正确目标
                  </Button>
                )}
                {current.source === 'healing' && (
                  <Popconfirm
                    title="将调用模型分析这份自愈样本"
                    description="仅验证结果，不会修改策略。外部模型会消耗 API 额度。"
                    okText="开始测试"
                    cancelText="取消"
                    onConfirm={() => perform(() => run([current], true))}
                  >
                    <Button disabled={pending || mode === 'off'} icon={<Sparkles size={15} />}>
                      单独测试 AI 自愈
                    </Button>
                  </Popconfirm>
                )}
                <Popconfirm
                  title="删除独立的测试用例？"
                  okText="删除"
                  cancelText="取消"
                  onConfirm={() =>
                    perform(async () => {
                      await api('/cases/' + current.id, 'DELETE')
                      showReport(undefined)
                      await reload()
                    })
                  }
                >
                  <Button type="text" danger disabled={pending}>
                    删除用例
                  </Button>
                </Popconfirm>
              </div>
            )}
          </>
        )}
        {stage && <p className="note">{stage}</p>}
        {entry && (
          <>
            <div className="line">
              <strong>SDK · {entry.sdkVersion}</strong>
              <small>
                平均 {speed?.mean} ms · P95 {speed?.p95} ms
              </small>
            </div>
            <Report rows={entry.results} detail={inspect} />
            {entry.results.length === 1 && <ResultInfo row={entry.results[0]} />}
          </>
        )}
        {!entry && !stage && (
          <div className="empty">
            <FlaskConical size={32} />
            <h3>{current ? '用预期目标检查当前匹配引擎' : '本组暂无用例'}</h3>
            <p>运行单项可检查误选、遗漏及候选评分。使用「本地回归」验证全部用例。</p>
          </div>
        )}
      </section>
      {detail && (
        <Sheet title="目标与匹配证据" close={() => inspect(undefined)} width={740}>
          <Details result={detail} />
          <ResultInfo row={detail} />
        </Sheet>
      )}
      {compare && history.length > 0 && (
        <CompareReports
          history={history}
          close={() => showHistory(false)}
          show={(r) => {
            showReport(r)
            showHistory(false)
          }}
        />
      )}
      {sample && (
        <Sheet title={sample.name} close={() => inspectSample(undefined)} width={780}>
          {sample.before && (
            <>
              <Button onClick={() => select(':before')}>查看修复前的冻结页面</Button>
              <details>
                <summary>修复前的指纹</summary>
                <pre>{JSON.stringify(sample.before.fingerprint, null, 2)}</pre>
              </details>
            </>
          )}
          {sample.report && <AnalysisCard advice={sample.report} />}
          <Images snapshot={sample.snapshot} />
          <details open>
            <summary>已保存的元素指纹</summary>
            <pre>
              {sample.fingerprint
                ? JSON.stringify(sample.fingerprint, null, 2)
                : '这份样本只保留了现场和预期目标。'}
            </pre>
          </details>
        </Sheet>
      )}
    </div>
  )
}
function ResultInfo({ row }: { row: TestResult }) {
  return (
    <>
      {row.reason && <p className={row.passed ? 'muted' : 'warn'}>{label(row.reason)}</p>}
      {row.analysis && <AnalysisCard advice={row.analysis} />}
      {row.details && <CandidateTable details={row.details} />}
    </>
  )
}
