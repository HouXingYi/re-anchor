import { useEffect, useState } from 'react'
import { Button, Popconfirm } from 'antd'
import { ArrowLeft, Eye, Play, Sparkles } from 'lucide-react'
import { invoke, fault } from '../bridge'
import { useAction, useStudio } from '../shared/hooks'
import { Viewport } from '../studio/Viewport'
import type { BlindResult, BlindSpec } from '../contracts'

const labels: Record<string, string> = {
  found: '找到目标',
  clarify: '需要追问',
  absent: '页面无此目标',
  update: '更新配置',
}
function passed(row: BlindResult) {
  return (
    row.expectedStatus === row.status &&
    row.targetOK &&
    row.groupOK &&
    row.fingerprintOK !== false &&
    row.urlOK
  )
}

export function BlindLab({ back }: { back: () => void }) {
  const { mode, lock } = useStudio()
  const { perform, pending, message } = useAction()
  const [list, load] = useState<BlindSpec[]>([])
  const [id, select] = useState('')
  const [rows, record] = useState<Record<string, BlindResult>>({})
  const [preview, show] = useState(false)
  const [running, setRunning] = useState('')
  const current = list.find((s) => s.id === id) || list[0]
  const row = rows[current?.id]
  useEffect(() => {
    invoke<BlindSpec[]>('testing.blindList')
      .then(load)
      .catch((e) => message.error(fault(e)))
  }, [])
  useEffect(() => {
    lock(pending || preview)
    return () => lock(false)
  }, [pending, preview, lock])
  useEffect(
    () => () => {
      if (preview) void invoke('testing.hide').catch(() => {})
    },
    [preview],
  )
  async function run(items: BlindSpec[], live = false) {
    if (items.length > 1) record({})
    try {
      for (const item of items) {
        setRunning(item.name)
        const result = await invoke<BlindResult>('testing.blind', { id: item.id, live })
        record((prev) => ({ ...prev, [item.id]: result }))
      }
    } finally {
      setRunning('')
    }
  }
  if (preview)
    return (
      <section className="lab-fixture">
        <header className="line">
          <Button icon={<ArrowLeft size={15} />} onClick={() => show(false)}>
            返回专项
          </Button>
          <h3>{current.name}</h3>
          <small>本地模拟页面</small>
        </header>
        <Viewport />
      </section>
    )
  const results = Object.values(rows)
  return (
    <div className="lab">
      <aside className="lab-nav">
        <Button disabled={pending} onClick={back} icon={<ArrowLeft size={15} />}>
          返回测试实验室
        </Button>
        <h2>AI 无点选专项 · {list.length}</h2>
        <div className="lab-list">
          {list.map((item) => (
            <button
              key={item.id}
              aria-pressed={current?.id === item.id}
              disabled={pending}
              onClick={() => select(item.id)}
            >
              <div>{item.name}</div>
              {rows[item.id] && (
                <small className={passed(rows[item.id]) ? 'ok' : 'warn'}>
                  {passed(rows[item.id]) ? '通过' : '未通过'}
                </small>
              )}
            </button>
          ))}
        </div>
        <Button
          data-testid="blind-all"
          type="primary"
          disabled={!list.length || pending}
          onClick={() => perform(() => run(list))}
          icon={<Play size={15} />}
        >
          本地检查全部归档回答
        </Button>
        <small>
          {results.length
            ? '已检查 ' + results.length + ' 项，通过 ' + results.filter(passed).length + ' 项'
            : '本地检查不消耗 API 额度。'}
        </small>
      </aside>
      {current && (
        <section className="lab-content">
          <header className="line lab-toolbar">
            <div className="flex">
              <small>不预先点选 · 模拟网页</small>
              <h2>{current.name}</h2>
            </div>
            <Button
              disabled={pending}
              icon={<Eye size={15} />}
              onClick={() =>
                perform(async () => {
                  await invoke('testing.show', { source: 'blind', id: current.id })
                  show(true)
                })
              }
            >
              查看场景
            </Button>
          </header>
          <div className="blind-instruction">
            <small>{current.url}</small>
            <h3>{current.instruction}</h3>
          </div>
          <div className="actions">
            <Button
              data-testid="blind-run"
              disabled={pending}
              onClick={() => perform(() => run([current]))}
            >
              检查归档回答
            </Button>
            <Popconfirm
              title="使用当前模型重新分析这一页？"
              description="仅发送这个模拟页面及问题。外部模型会消耗 API 额度。"
              okText="运行一次"
              cancelText="取消"
              onConfirm={() => perform(() => run([current], true))}
            >
              <Button disabled={pending || !mode || mode === 'off'} icon={<Sparkles size={15} />}>
                重新询问 AI
              </Button>
            </Popconfirm>
          </div>
          {running && <p>正在检查 · {running}</p>}
          {row ? (
            <BlindDetails row={row} />
          ) : (
            <p className="muted">
              使用先前的 Kimi
              回答检查本地引擎能否生成准确的指纹，或单独询问当前模型。预期答案仅在本地用于评分，不会发送给模型。
            </p>
          )}
        </section>
      )}
    </div>
  )
}
function BlindDetails({ row }: { row: BlindResult }) {
  const values = [
    ['回答', labels[row.status] || row.status, row.status === row.expectedStatus],
    ['目标', row.actual.length + ' / ' + row.expected.length, row.targetOK],
    ['独立指纹', row.fingerprints + ' / ' + row.expectedGroups, row.groupOK],
    [
      '重新匹配',
      row.fingerprintOK === null ? '无需匹配' : row.fingerprintOK ? '一致' : '不一致',
      row.fingerprintOK,
    ],
    [
      '网址示例',
      row.urls.length
        ? row.urls.filter((t) => t.expected === t.actual).length + ' / ' + row.urls.length
        : '未指定',
      row.urls.length ? row.urlOK : null,
    ],
  ] as const
  return (
    <div className="case-detail" data-testid="blind-result">
      <h3>
        {passed(row) ? '检查通过' : '有差异'} ·{' '}
        {row.source === 'archive'
          ? 'Kimi 归档回答'
          : row.source === 'fixture'
            ? '模拟模型'
            : '当前模型'}{' '}
        · {row.durationMs} ms
      </h3>
      <div className="stats">
        {values.map(([label, value, ok]) => (
          <div key={label}>
            <small>{label}</small>
            <strong className={ok === false ? 'warn' : ''}>{value}</strong>
          </div>
        ))}
      </div>
      <p>{row.reason}</p>
      {row.truncated && <p className="warn">页面索引已截断，部分元素未参与分析。</p>}
      {row.status !== row.expectedStatus && <p>原本应当{labels[row.expectedStatus]}</p>}
      {row.groups.map((group, i) => (
        <p key={i}>
          {group.name} · {group.ids.join('、')}
        </p>
      ))}
      {row.missing.length > 0 && <p className="warn">遗漏 {row.missing.join('、')}</p>}
      {row.extra.length > 0 && <p className="warn">多选 {row.extra.join('、')}</p>}
      {row.unresolved.length > 0 && (
        <p className="warn">无法生成指纹 · {row.unresolved.join('、')}</p>
      )}
      {row.pattern && <pre>{row.pattern}</pre>}
      {row.urls.map((t) => (
        <small key={t.url} className={t.actual !== t.expected ? 'warn' : ''}>
          {t.actual === t.expected ? '✓' : '×'} 应{t.expected ? '匹配' : '排除'} {t.url}
        </small>
      ))}
    </div>
  )
}
