import { useEffect, useState } from 'react'
import { App, Button, Popconfirm } from 'antd'
import { Clipboard, History, RefreshCw } from 'lucide-react'
import type { ModelCall, TraceEntry, TraceList } from '../contracts'
import { invoke, fault, clipboard } from '../bridge'
import { Sheet } from '../shared/components'
import { useStudio } from '../shared/hooks'

const titles = {
  configure: '配置对话',
  repair: 'AI 自愈',
  test: '自愈测试',
  blind: '无点选专项',
  capture: '采集分析',
}
const failures: Record<string, string> = {
  AI_DISABLED: '未启用模型',
  PROVIDER_HTTP: '模型服务拒绝了请求',
  PROVIDER_NETWORK: '未收到模型服务响应',
  PROVIDER_OUTPUT: '无法解析模型输出',
  AI_TIMEOUT: '等待模型超时',
  INVALID_INPUT: '请求内容未通过检查',
  INVALID_EVIDENCE: '返回的建议未通过数据校验',
  AI_UNAVAILABLE: '分析服务不可用',
  CONTEXT_TOO_LARGE: '页面信息过大',
}
const verdicts = { accepted: '验证通过', rejected: '验证失败', skipped: '未应用' }
const networkLabels: Record<NonNullable<ModelCall['networkError']>, string> = {
  connect_timeout: '建立连接超时',
  connect: '无法建立连接',
  tls: '加密连接失败',
  proxy: '代理连接失败',
  dns: '无法解析域名',
  read_timeout: '等待回复超时',
  read: '接收回复时断开',
  write: '发送时断开',
  protocol: '响应不完整',
  pool_timeout: '等待可用连接超时',
  other: '网络错误',
}
export function callStatus(row: TraceEntry) {
  const call = row.modelCall
  if (row.status === 'pending') return '等待响应'
  if (row.status === 'interrupted') return '上次运行已中断'
  if (call?.mode === 'fixture') return '本地模拟 · 未请求外部模型'
  if (call?.httpStatus) return '模型服务已响应 · HTTP ' + call.httpStatus
  if (call?.attempted) return '已尝试发送 · 无 HTTP 回执'
  if (call?.attempted === false) return '未发送到外部模型'
  return '无外部请求凭据'
}

function readableContent(content: string) {
  try {
    return JSON.stringify(JSON.parse(content), null, 2)
  } catch {
    return content
  }
}
function CallDetails({ row }: { row: TraceEntry }) {
  const { message } = App.useApp()
  const call = row.modelCall
  const id = call?.requestId
  const error = call?.errorCode
  const date = new Date(row.startedAt)
  const failure = row.status === 'failed' || row.review?.verdict === 'rejected'
  const title = row.review
    ? verdicts[row.review.verdict]
    : row.status === 'failed'
      ? '调用失败'
      : row.status === 'ok'
        ? '已返回'
        : row.status === 'pending'
          ? '请求中'
          : '未完成'
  const model = call?.mode === 'fixture' ? '本地样例' : call?.model || '模型未知'
  return (
    <article className="call-details" data-testid="call-details">
      <div className="line">
        <h2 className="flex">{titles[row.operation]}</h2>
        <span className={failure ? 'warn' : row.review?.verdict === 'accepted' ? 'good' : 'muted'}>
          {title}
        </span>
      </div>
      <section className="call-outcome">
        <strong>{callStatus(row)}</strong>
        {row.error && <p className="warn">{row.error}</p>}
        {error && (
          <p className="warn">
            {failures[error] || '模型调用异常'}（{error}）
          </p>
        )}
        {row.review && <p className={failure ? 'warn' : ''}>{row.review.reason}</p>}
      </section>
      <dl>
        <dt>开始时间</dt>
        <dd title={row.startedAt}>{date.toLocaleString('zh-CN', { hour12: false })} · 本机时间</dd>
        <dt>模型</dt>
        <dd>
          {model}
          {call?.mode === 'external' && call.provider ? ' · ' + call.provider : ''}
        </dd>
        <dt>调用耗时</dt>
        <dd>
          {row.durationMs == null ? '—' : row.durationMs + ' ms'}
          {call?.attempted ? '（其中分析服务 ' + call.elapsedMs + ' ms）' : ''}
        </dd>
        {call?.connectionRetries === 1 && (
          <>
            <dt>连接</dt>
            <dd>发送前重连了 1 次</dd>
          </>
        )}
        {call?.networkError && (
          <>
            <dt>网络诊断</dt>
            <dd>{networkLabels[call.networkError]}</dd>
          </>
        )}
        <dt>Token</dt>
        <dd>
          输入 {call?.inputTokens ?? '—'}　输出 {call?.outputTokens ?? '—'}
        </dd>
        <dt>请求 ID</dt>
        <dd className="call-id">
          <code>{id || '未取得'}</code>
          {id && (
            <Button
              size="small"
              type="text"
              icon={<Clipboard size={13} />}
              aria-label="复制供应商请求 ID"
              onClick={() =>
                void clipboard(id)
                  .then(() => message.success('已复制请求 ID'))
                  .catch((e) => message.error(fault(e)))
              }
            />
          )}
        </dd>
        {call?.completionId && (
          <>
            <dt>回答 ID</dt>
            <dd>
              <code>{call.completionId}</code>
            </dd>
          </>
        )}
        <dt>本地编号</dt>
        <dd>
          <code>{row.id}</code>
        </dd>
      </dl>
      {call?.mode === 'external' && (
        <small>
          与模型后台核对时请使用供应商的请求 ID。未取得的数据用「—」表示，实际计费以供应商记录为准。
        </small>
      )}
      {call?.content ? (
        <details key={row.id} className="call-payload">
          <summary>查看模型原始回复</summary>
          <pre>{readableContent(call.content)}</pre>
        </details>
      ) : call?.truncated ? (
        <small>模型回复较长、格式异常或含敏感字段，未保留原文。</small>
      ) : null}
    </article>
  )
}

function HistorySheet({ close }: { close: () => void }) {
  const [snapshot, set] = useState<TraceList>({ records: [] })
  const [selected, select] = useState('')
  const [problem, report] = useState('')
  const [revision, refresh] = useState(0)
  const [loading, wait] = useState(true)
  const { records, warning } = snapshot
  const current = records.find((r) => r.id === selected) || records[0]
  useEffect(() => {
    let active = true
    let timer: number | undefined
    async function read() {
      try {
        const result = await invoke<TraceList>('ai.logs')
        if (!active) return
        set(result)
        report('')
        if (
          result.records.some(
            (r) =>
              r.status === 'pending' ||
              (r.status === 'ok' && !r.review && Date.now() - Date.parse(r.startedAt) < 15000),
          )
        ) {
          timer = window.setTimeout(read, 1200)
        }
      } catch (e) {
        if (active) report(fault(e))
      } finally {
        if (active) wait(false)
      }
    }
    void read()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [revision])
  return (
    <Sheet title="AI 调用记录" close={close} width={860}>
      <div className="line">
        <small className="flex">
          当前账号在本机最近 100 次分析 · 不记录输入的网页、截图和密钥。模型回复可能包含页面文字。
        </small>
        <Button
          size="small"
          type="text"
          icon={<RefreshCw size={14} />}
          onClick={() => refresh((n) => n + 1)}
        >
          刷新
        </Button>
        <Popconfirm
          title="清空当前账号在本机的 AI 调用记录？"
          description="仅删除本地记录，保留策略和草稿。"
          okText="清空"
          cancelText="取消"
          onConfirm={async () => {
            try {
              await invoke('ai.clear')
              select('')
              refresh((n) => n + 1)
            } catch (e) {
              report(fault(e))
            }
          }}
        >
          <Button size="small" type="text" disabled={!records.length} danger>
            清空
          </Button>
        </Popconfirm>
      </div>
      {(problem || warning) && <p className="warn">{problem || warning}</p>}
      {!current ? (
        <div className="empty call-empty">
          <History size={29} />
          <h3>{loading ? '正在读取…' : '暂无调用记录'}</h3>
          {!loading && (
            <p>发送配置对话、发起自愈或单独询问 AI 后可在这里核对。点选和本地回归不会调用模型。</p>
          )}
        </div>
      ) : (
        <div className="call-layout">
          <div className="call-list" aria-label="分析请求">
            {records.map((row) => (
              <button
                type="button"
                key={row.id}
                aria-pressed={current.id === row.id}
                onClick={() => select(row.id)}
              >
                <strong>{titles[row.operation]}</strong>
                <small>{new Date(row.startedAt).toLocaleString('zh-CN', { hour12: false })}</small>
                <span>
                  {row.modelCall?.mode === 'fixture' ? '本地模拟' : row.modelCall?.model || '—'} ·{' '}
                  {row.review
                    ? verdicts[row.review.verdict]
                    : row.status === 'failed'
                      ? '失败'
                      : row.status === 'ok'
                        ? '已返回'
                        : row.status === 'interrupted'
                          ? '中断'
                          : '等待中'}
                </span>
              </button>
            ))}
          </div>
          <CallDetails row={current} key={current.id} />
        </div>
      )}
    </Sheet>
  )
}
export function CallHistory() {
  const { activeDialog } = useStudio()
  const [open, show] = useState(false)
  return (
    <>
      <Button
        type="text"
        data-testid="ai-history"
        title="AI 调用记录"
        aria-label="AI 调用记录"
        icon={<History size={16} />}
        disabled={activeDialog && !open}
        onClick={() => show(true)}
      >
        <span className="call-button-text">AI 记录</span>
      </Button>
      {open && <HistorySheet close={() => show(false)} />}
    </>
  )
}
