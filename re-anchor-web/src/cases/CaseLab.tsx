import { useState, useEffect } from 'react'
import { Button } from 'antd'
import { ArrowLeft, RotateCw, Play, ChevronRight, Clock3, X, ListChecks } from 'lucide-react'

import type { TestResult } from '../contracts'
import { time } from '../presentation'
import { useAction } from '../shared/hooks'
import { Sheet } from '../shared/components'
import { fault, invoke, hideView } from '../bridge'
import { Viewport } from '../studio/Viewport'

import { summarize } from './metrics'
import { runCase } from './execution'
import { useCaseCatalog } from './useCaseCatalog'
import { listHistory, loadHistory, saveHistory, type HistoryEntry } from './history'
import { CaseList, CaseDescription } from './CaseCatalog'
import { Details, Report } from './Report'

export function CaseLab({ lock }: { lock: (on: boolean) => void }) {
  const { pending, perform } = useAction()
  const [error, setError] = useState('')
  const catalog = useCaseCatalog(setError)
  const { source, builtin, list, selected, current, samples, onRegistered } = catalog
  const [entry, show] = useState<HistoryEntry>()
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [detail, showDetail] = useState<TestResult>()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [view, preview] = useState(false)
  const [phase, setPhase] = useState('')
  useEffect(() => {
    lock(pending || view)
    return () => lock(false)
  }, [pending, view, lock])
  useEffect(() => {
    listHistory()
      .then((items) => setHistory((previous) => [...previous, ...items]))
      .catch((error) => setError(fault(error)))
  }, [])
  async function run(mode: 'single' | 'batch') {
    if (!selected) return
    const batch = mode === 'batch' ? list : [selected]
    const snapshot = mode === 'single' && !builtin ? current : undefined
    setPhase('正在核对 ' + batch.length + ' 个用例')
    setError('')
    try {
      // One isolated browser surface is available. Run cases sequentially, preserving display order.
      const results: TestResult[] = []
      for (const [index, item] of batch.entries()) {
        setPhase(`验证 ${index + 1}/${batch.length} · ${item.name}`)
        results.push(await runCase(item, source, snapshot))
      }
      setPhase('保存判定记录')
      const id = await saveHistory({
        source,
        batch,
        registered: samples,
        onRegistered,
        version: snapshot?.version,
        results,
      }).catch((error) => {
        setError('结果可查看，历史未完整保存。' + fault(error))
        return crypto.randomUUID()
      })
      const title =
        mode === 'batch'
          ? (builtin ? '内置交互' : '现场快照') + ' · ' + results.length + ' 条'
          : results[0].name || selected.name
      const report = { id, title, results, at: Date.now() }
      setHistory((old) => [report, ...old])
      show(report)
    } finally {
      setPhase('')
    }
  }
  async function readReport(item: HistoryEntry) {
    show(await loadHistory(item))
    setHistoryOpen(false)
  }
  function openPreview() {
    if (!selected) return
    void perform(async () => {
      await invoke('testing.open', { fixture: selected.id })
      preview(true)
    })
  }
  if (view && selected)
    return (
      <section className="lab-fixture">
        <header className="line">
          <h2>{selected.name} · 交互模拟</h2>
          <div className="actions">
            <Button
              icon={<RotateCw size={15} />}
              onClick={() => perform(() => invoke('testing.open', { fixture: selected.id }))}
            >
              复位
            </Button>
            <Button
              type="primary"
              icon={<ArrowLeft size={15} />}
              onClick={() =>
                perform(async () => {
                  await hideView()
                  await invoke('testing.close')
                  preview(false)
                })
              }
            >
              返回用例集
            </Button>
          </div>
        </header>
        <Viewport />
      </section>
    )
  return (
    <div className="lab">
      <CaseList
        catalog={catalog}
        pending={pending}
        historyCount={history.length}
        openHistory={() => setHistoryOpen(true)}
        clearReport={() => show(undefined)}
      />
      <main className="lab-content">
        <div className="line lab-toolbar">
          <div>
            <small>
              {builtin ? '内置交互' : '现场快照'} / {list.length} 个用例
            </small>
            <h2>{entry?.title || selected?.name || '现场用例'}</h2>
          </div>
          <div className="actions">
            {entry && (
              <Button icon={<X size={14} />} onClick={() => show(undefined)} disabled={pending}>
                收起报告
              </Button>
            )}
            <Button
              disabled={!list.length || pending || (!builtin && !current)}
              icon={<ListChecks size={16} />}
              onClick={() => perform(() => run('batch'))}
            >
              批量运行
            </Button>
            <Button
              type="primary"
              loading={pending}
              disabled={!selected || (!builtin && !current)}
              icon={<Play size={15} />}
              onClick={() => perform(() => run('single'))}
            >
              运行当前用例
            </Button>
          </div>
        </div>
        {error && <div className="note caution">{error}</div>}
        {phase && (
          <div className="note">
            <Clock3 size={16} />
            {phase}
          </div>
        )}
        {entry ? (
          <>
            <p className="muted">运行时间 · {time(entry.at)}</p>
            <Report rows={entry.results} detail={showDetail} />
          </>
        ) : (
          <CaseDescription catalog={catalog} pending={pending} openPreview={openPreview} />
        )}
      </main>
      {detail && (
        <Sheet title="对象判定详情" close={() => showDetail(undefined)}>
          <Details result={detail} />
        </Sheet>
      )}
      {historyOpen && (
        <Sheet title="运行记录" close={() => setHistoryOpen(false)}>
          {history.map((item) => (
            <button
              className="record"
              key={item.id}
              onClick={() => perform(() => readReport(item))}
            >
              <div>
                <strong>{item.title}</strong>
                <small>{time(item.at)}</small>
              </div>
              {item.results.length > 0 && (
                <span>
                  {summarize(item.results).passed}/{item.results.length} 通过
                </span>
              )}
              <ChevronRight size={14} />
            </button>
          ))}
        </Sheet>
      )}
    </div>
  )
}
