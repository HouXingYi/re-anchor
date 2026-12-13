/** Wire values only. No live page, DOM handles or credentials cross this interface. */
export type Workspace = 'browse' | 'replay' | 'testing'
export interface Environment { id: string; name: string; state?: string }
export type Scope = 'one' | 'onePerUnit' | 'many'
export type Risk = 'read' | 'possibleWrite' | 'unknown'
export interface Fingerprint {
  schemaVersion: number
  enginePolicy: string
  intent: string
  scope: { origin: string; pathPrefix?: string; roots: { kind: string }[] }
  region?: { css: string }
  units?: { css: string; unitKey?: string }
  identity?: { expected: string }
  target: {
    cardinality: Scope
    css: string[]
    signals?: { kind: string; equals?: string; name?: string; css?: string }[]
    exclude?: { kind: string; css?: string }[]
  }
  verify?: { coverage: string; empty: string; ready?: string }
}
export interface Step {
  id?: string
  action: string
  intent: string
  risk?: Risk
  locator: Fingerprint
  after?: unknown[]
}
export interface Candidate { name: string; fingerprint: Fingerprint; explanation?: string }
export interface Pick { intent: string; fingerprint: Fingerprint; candidates: Candidate[]; summary?: string }
export interface Evidence {
  count: number
  decision: string
  reasonCode?: string
  rawCount?: number
  missingUnits?: string[]
  conflicts?: unknown[]
  source: string
  contextRevision: number
  documentEpoch: string
  sdkVersion: string
  items?: string[]
  labels?: string[]
  verification?: { rawCount?: number; coveredUnits?: string[]; unitCount?: number }
}
export interface Revision {
  revision: number
  fingerprint: Fingerprint
  steps: Step[]
  startUrl: string
  confirmedAt?: string
  reason?: string
}
export type Schedule = { enabled: boolean; cadence: 'daily' | 'weekly' | 'monthly' | 'custom'; days?: number; nextAt?: string }
export interface Task extends Revision {
  id: string
  taskId: string
  activeRev: number
  name: string
  envId: string
  schedule?: Schedule
  pathDigest: string
  grants?: { id: string; mode: string; state: string }[]
}
export interface Run {
  envId?: string
  id?: string
  runId: string
  taskId: string
  status: string
  revision?: number
  trigger?: string
  startedAt?: string
  finishedAt?: string
  endedAt?: string
  result?: { observation?: Partial<Evidence>; message?: string }
  stepEvents?: { stepNo: number; status: string; events: { at: string }[] }[]
  steps?: Step[]
  stepNo?: number
  total?: number
  message?: string
  decision?: string
  targetChecked?: boolean
  hitCount?: number | null
  reasonCode?: string
  observation?: Partial<Evidence>
}
export interface Repair {
  id: string
  proofRunId?: string
  runId: string
  baseRevision: number
  positionKey: string
  fingerprint: Fingerprint
  diff?: unknown
  status: string
}
export interface AIResult {
  toolCallId?: string
  job?: { id: string; operation: string; turn: number; toolCallId?: string }
  mode?: string
  kind?: string
  question?: string
  intent?: string
  suggestions?: string[]
  candidates?: { ref: string; name: string; explanation?: string; css?: string | string[]; cardinality?: Scope }[]
  risks?: { stepNo: number; risk: Risk; reason: string }[]
}
export interface SnapshotNode { tag: string; attrs: Record<string, string>; children: SnapshotNode[]; text?: string }
export interface Snapshot { tree: SnapshotNode; truncated: boolean; count: number; sdkVersion: string }
export interface Sample {
  id: string
  caseId?: string
  fixture?: string
  name: string
  version: number
  expected: string[]
  snapshot: Snapshot | SnapshotNode
  fingerprint: Fingerprint
  description?: string
  actual?: string[]
  source: 'fixture' | 'snapshot'
  versions?: Sample[]
}
export interface Fixture { id: string; name: string; description: string; expected: string[]; group: string }
export interface TestResult {
  id: string
  name?: string
  passed?: boolean
  actual: string[] | null
  expected: string[]
  durationMs: number
  stage?: string
  source?: string
  reason?: string
  status?: string
  decision?: string
  raw?: { actual: string[] | null; durationMs: number; decision?: string }
}

export const defaultURL = 'http://127.0.0.1:4173/'
export const scopeLabels = { one: '单个元素', onePerUnit: '每行一个', many: '多个元素' }
export const riskLabels = { read: '浏览', possibleWrite: '可能提交', unknown: '影响待核' }
const statuses: Record<string, string> = {
  RUNNING: '运行中', PAUSED: '已暂停', CANCELLED: '已终止', FAILED: '未通过',
  SUCCEEDED: '已通过', REVIEWED: '已人工复核', OUTCOME_UNKNOWN: '结果待核实', PENDING: '等待执行',
  INTERRUPTED: '执行中断', VERIFIED: '已核验', SENT: '已发送', DISPATCH_INTENT: '待执行',
  matched: '匹配成功', waiting: '等待目标出现', empty: '符合空集合', mismatch: '匹配异常',
  uncertain: '证据不足', unavailable: '页面不可用', syntax: 'CSS 语法错误', direct: '直接匹配', local: 'L1 自适应',
  AUTH_EXPIRED: '登录已过期，请回到浏览区登录', GRANT_STALE: '路径已变更，请重新授权',
  ROOT_UNAVAILABLE: '无法进入页面边界', OBJECT_MISSING: '指定对象不存在', SCOPE_UNRESOLVED: '无法确定安全的采集区域',
  COVERAGE_UNPROVEN: '缺少完整覆盖的证据', AMBIGUOUS: '发现多个可能的目标', AI_UNAVAILABLE: 'AI 不可用，请手动调整',
  AMBIGUOUS_TARGET: '当前证据不能唯一识别此目标', SENSITIVE_CONTROL: '敏感控件已跳过', SENSITIVE_VALUE: '输入含敏感内容',
  CAPTURE_FAILED: '无法采集', STEP_NOT_FOUND: '前置对象不存在', REGION_UNAVAILABLE: '局部区域不可用',
  INSUFFICIENT_EVIDENCE: '目标证据不足', TARGET_MISSING: '缺少目标控件', IDENTITY_UNPROVEN: '对象身份无法确认',
  UNVERIFIED_ACTION: '尚未核实操作结果', CLIENT_DISCONNECTED: '客户端已断开', INVALID_SELECTOR: '选择器语法无效',
  WAITING_REPLAY: '等待进入回放区', CONTROL_BUSY: '其他任务正在执行', none: '未匹配',
}
export function label(status?: string) { return status ? statuses[status] || status : '—' }
export function time(value?: string | number) {
  if (!value || Number.isNaN(+new Date(value))) return '—'
  return new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}
export function validURL(input: string) {
  const value = input.trim()
  if (!value) throw Error('请填写网址')
  const url = new URL(value.includes('://') ? value : 'https://' + value)
  if (!['http:', 'https:'].includes(url.protocol) || url.password || url.username) throw Error('仅支持不含登录凭据的 HTTP 或 HTTPS 网址')
  return url.href
}
export function canPublish(evidence?: Evidence) {
  return evidence?.decision === 'matched' && evidence.count > 0 && !evidence.missingUnits?.length && !evidence.conflicts?.length
}
export function sameEvidence(a: Evidence, b: Evidence) {
  return a.documentEpoch === b.documentEpoch && a.contextRevision === b.contextRevision &&
    a.count === b.count && a.decision === b.decision && JSON.stringify(a.items) === JSON.stringify(b.items)
}
export function localCandidates(pick: Pick, manual?: Fingerprint) {
  const pool = pick.candidates.length ? pick.candidates.slice() : [{ name: '元素特征', fingerprint: pick.fingerprint }]
  if (manual) pool.push({ name: '用户调整的局部 CSS', fingerprint: manual })
  const result: Candidate[] = []
  function add(c: Candidate) {
    const target = c.fingerprint.target
    const duplicate = result.some(o => o.fingerprint.target.cardinality === target.cardinality &&
      (o.name === c.name || o.fingerprint.target.css.join(',') === target.css.join(',')))
    if (!duplicate && result.length < 12) result.push(c)
  }
  pool.forEach(add)
  // Older extensions supply one strategy per scope. Derive an attribute option if absent.
  for (const c of pool) {
    const fp = c.fingerprint
    const attr = fp.target.signals?.find(s => s.kind === 'attribute' && s.name && typeof s.equals === 'string')
    if (attr?.name && attr.equals && /^[\w-]+$/.test(attr.name) && /^[\w-]+$/.test(attr.equals)) {
      const selector = '[' + attr.name + '="' + attr.equals + '"]'
      if (result.some(item => item.fingerprint.target.cardinality === fp.target.cardinality &&
        (item.name.includes('稳定操作属性') || item.fingerprint.target.css.includes(selector)))) continue
      add({ name: '稳定操作属性', explanation: '沿用范围与身份条件，依赖业务属性保持不变。',
        fingerprint: { ...fp, target: { ...fp.target, css: [selector] } } })
    }
  }
  return result
}
export function candidatePlan(pool: Candidate[], scope: Scope, intent: string, ai?: AIResult): Candidate[] {
  const ordered = new Map<string, Candidate>()
  function add(ref: string, explanation?: string) {
    const item = pool.find((_, i) => ref === 'c' + i)
    if (!item || item.fingerprint.target.cardinality !== scope || ordered.has(ref)) return
    ordered.set(ref, { ...item, explanation: explanation || item.explanation,
      fingerprint: { ...item.fingerprint, intent: intent.trim() } })
  }
  // A model may rank known local references, never supply executable CSS.
  for (const c of ai?.candidates || []) if (!c.cardinality || c.cardinality === scope) add(c.ref, c.explanation)
  if (!ordered.size) pool.forEach((_, i) => add('c' + i))
  return [...ordered.values()]
}
export function compare(expected: string[], actual: string[] | null) {
  if (!actual) return null
  const missing = [...expected], extra: string[] = [], correct: string[] = []
  for (const key of actual) {
    const i = missing.indexOf(key)
    if (i < 0) extra.push(key)
    else correct.push(...missing.splice(i, 1))
  }
  return { correct, extra, missing, exact: extra.length === 0 && missing.length === 0 }
}
export function summarize(rows: TestResult[]) {
  const comparisons = rows.map((r) => compare(r.expected, r.actual))
  const applicable = comparisons.filter((r) => r !== null)
  return {
    accurate: applicable.filter((r) => r.exact).length, tested: applicable.length,
    extra: applicable.reduce((n, r) => n + r.extra.length, 0),
    missing: applicable.reduce((n, r) => n + r.missing.length, 0),
    passed: rows.filter((r, i) => r.passed !== false && comparisons[i]?.exact).length,
    duration: rows.reduce((n, r) => n + r.durationMs, 0),
  }
}
export function maskText(value: string) {
  return value.slice(0, 512)
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '[网址]')
    .replace(/(?:password|cookie|token|authorization|验证码|密码|口令|密钥|bearer)\s*[:：=]?\s*[^\s，。]*/gi, '[已隐藏]')
    .replace(/[a-z0-9._%+-]+@[\w.-]+\.[a-z]{2,}/gi, '[邮箱]')
    .replace(/\b[a-z0-9]+(?:[-_][a-z0-9]+)*[-_]\d{3,}\b/gi, '[业务编号]')
    .replace(/\d{6,}/g, '[数字]').slice(0, 512)
}
export const isActive = (run?: Run) => run?.status === 'RUNNING' || run?.status === 'PAUSED'
