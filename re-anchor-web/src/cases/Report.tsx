import { useState } from 'react'
import { Button, Table } from 'antd'
import { ChevronRight, CircleCheck, CircleX, ListChecks } from 'lucide-react'

import type { TestResult } from '../contracts'
import { label } from '../presentation'
import { Heading } from '../shared/components'

import { compare, summarize } from './metrics'

export function Expected({ values }: { values: string[] }) {
  const [expanded, expand] = useState(false)
  return (
    <div className="keys">
      {(expanded ? values : values.slice(0, 18)).map((v, i) => (
        <code key={i}>{v}</code>
      ))}
      {!values.length && <span>空集合</span>}
      {values.length > 18 && (
        <button className="link" onClick={() => expand(!expanded)}>
          {expanded ? '收起' : '全部 ' + values.length + ' 项'}
        </button>
      )}
    </div>
  )
}

function CaseStatus({ row }: { row: TestResult }) {
  if (!row.actual) return <small>未执行</small>
  return (
    <span className={'state ' + (row.passed ? 'good' : 'bad')}>
      {row.passed ? <CircleCheck size={14} /> : <CircleX size={14} />}
      {row.passed ? '通过' : '未通过'}
    </span>
  )
}

export function Details({ result }: { result: TestResult }) {
  const original = result.raw && compare(result.expected, result.raw.actual)
  const final = compare(result.expected, result.actual)
  return (
    <>
      <div className="line">
        <strong>{result.name}</strong>
        <CaseStatus row={result} />
      </div>
      {result.reason && <p className="muted wrap">{label(result.reason)}</p>}
      <h3>独立预期 · {result.expected.length}</h3>
      <Expected values={result.expected} />
      {original && (
        <>
          <Heading extra={<small>{result.raw!.durationMs.toFixed(1)} ms</small>}>
            原始 CSS · {original.correct.length} 正确 / {original.extra.length} 误选 /{' '}
            {original.missing.length} 漏选
          </Heading>
          <Expected values={result.raw!.actual || []} />
        </>
      )}
      {final && (
        <>
          <Heading extra={<small>{result.durationMs.toFixed(1)} ms</small>}>
            {label(result.source)} · {label(result.decision)}
          </Heading>
          <h3 className="good">正确命中 · {final.correct.length}</h3>
          <Expected values={final.correct} />
          {!!final.extra.length && (
            <>
              <h3 className="bad">误命中 · {final.extra.length}</h3>
              <Expected values={final.extra} />
            </>
          )}
          {!!final.missing.length && (
            <>
              <h3 className="warn">漏命中 · {final.missing.length}</h3>
              <Expected values={final.missing} />
            </>
          )}
        </>
      )}
    </>
  )
}

export function Report({
  rows,
  detail,
}: {
  rows: TestResult[]
  detail: (row: TestResult) => void
}) {
  const stats = summarize(rows)
  const raw = summarize(rows.flatMap((r) => (r.raw ? [{ ...r, ...r.raw, passed: undefined }] : [])))
  const local = summarize(rows.filter((r) => r.source === 'local'))
  return (
    <section className="report">
      <div className="line">
        <h2>
          <ListChecks size={18} />
          判定报告
        </h2>
        <span className="muted">
          {stats.passed} 通过 · {stats.tested - stats.passed} 未通过 · {rows.length - stats.tested}{' '}
          未执行
        </span>
      </div>
      <div className="stats">
        {[
          [
            '对象完全一致',
            stats.tested ? ((100 * stats.accurate) / stats.tested).toFixed(1) + '%' : '—',
          ],
          ['准确用例 / 参测', stats.accurate + ' / ' + stats.tested],
          ['误命中', stats.extra],
          ['漏命中', stats.missing],
          ['验证耗时', stats.duration.toFixed(1) + ' ms'],
        ].map(([name, value]) => (
          <div key={name}>
            <small>{name}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <p className="muted">
        原始 CSS 准确 {raw.accurate}/{raw.tested}　·　L1 还原准确 {local.accurate}/{local.tested}
        　·　L2 未执行，修复验证见回放记录
      </p>
      <Table<TestResult>
        rowKey="id"
        dataSource={rows}
        pagination={rows.length > 15 ? { pageSize: 15, showSizeChanger: false } : false}
        size="small"
        scroll={{ x: 610 }}
        columns={[
          {
            title: '用例',
            dataIndex: 'name',
            render: (_, row) => (
              <button className="link" onClick={() => detail(row)}>
                {row.name}
              </button>
            ),
          },
          { title: '判定', width: 88, render: (_, row) => <CaseStatus row={row} /> },
          { title: '来源', width: 102, render: (_, row) => label(row.source) },
          {
            title: '正确 / 误 / 漏',
            width: 117,
            render: (_, row) => {
              const diff = compare(row.expected, row.actual)
              return diff
                ? diff.correct.length + ' / ' + diff.extra.length + ' / ' + diff.missing.length
                : '—'
            },
          },
          {
            title: '耗时',
            width: 95,
            render: (_, row) => (row.actual ? row.durationMs.toFixed(1) + ' ms' : '—'),
          },
          {
            title: '',
            width: 45,
            render: (_, row) => (
              <Button
                size="small"
                type="text"
                aria-label="查看判定详情"
                onClick={() => detail(row)}
                icon={<ChevronRight size={15} />}
              />
            ),
          },
        ]}
      />
    </section>
  )
}
