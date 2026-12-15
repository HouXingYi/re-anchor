import { useState } from 'react'
import { Select } from 'antd'
import type { ReportEntry } from '../contracts'
import { time } from '../shared/rules'
import { Sheet } from '../shared/components'
import { changes, timings } from './execution'
import { summarize } from './metrics'

const title = (r: ReportEntry) =>
  r.sdkVersion + ' · ' + time(r.createdAt) + ' · ' + r.results.length + ' 条 · ' + r.id.slice(-5)
export function CompareReports({
  history,
  close,
  show,
}: {
  history: ReportEntry[]
  close: () => void
  show: (entry: ReportEntry) => void
}) {
  const [next, choose] = useState(history[0].id)
  const [old, baseline] = useState(history[1]?.id)
  const a = history.find((entry) => entry.id === old)
  const b = history.find((entry) => entry.id === next)!
  const delta = a && changes(a, b)
  const options = history.map((entry) => ({ value: entry.id, label: title(entry) }))
  return (
    <Sheet title="运行记录与版本对比" close={close} width={790}>
      <label>
        基准报告
        <Select
          value={a?.id}
          onChange={baseline}
          placeholder="再次运行后可对比"
          options={options.filter((o) => o.value !== b.id)}
        />
      </label>
      <label>
        查看报告
        <Select
          value={b.id}
          onChange={(id) => {
            choose(id)
            if (old === id) baseline(next)
          }}
          options={options}
        />
      </label>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>SDK 版本</th>
              <th>通过 / 已执行</th>
              <th>误选 / 漏选</th>
              <th>平均 / P95</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {[a, b].map((entry, i) => {
              if (!entry) return null
              const stats = summarize(entry.results)
              const speed = timings(entry.results)
              return (
                <tr key={i}>
                  <td>{entry.sdkVersion}</td>
                  <td>
                    {stats.passed} / {stats.tested}
                  </td>
                  <td>
                    {stats.extra} / {stats.missing}
                  </td>
                  <td>
                    {speed.mean} / {speed.p95} ms
                  </td>
                  <td>
                    <button className="link" onClick={() => show(entry)}>
                      查看结果
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {delta && (
        <>
          <p className="muted">仅比较两次均执行且预期一致的 {delta.compared} 个用例。</p>
          <h3 className="bad">通过变为失败 · {delta.regressions.length}</h3>
          {delta.regressions.map((r) => (
            <p key={r.id}>{r.name}</p>
          ))}
          <h3 className="good">失败变为通过 · {delta.improved.length}</h3>
          {delta.improved.map((r) => (
            <p key={r.id}>{r.name}</p>
          ))}
        </>
      )}
    </Sheet>
  )
}
