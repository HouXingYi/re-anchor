/** Development-only in-memory sandbox. Excluded by Vite when building the desktop renderer. */
import type { StudioBridge, WireEvent } from './bridge'
import type { Fingerprint, Fixture, Run, Sample, SnapshotNode, Task, TestResult } from './model'
import { compare, defaultURL } from './model'

export const products = [
  ['CB-201', '编织充电线 · 深海蓝', '2', '39.00'],
  ['CH-065', '旅行快充头 · 雪白', '1', '128.00'],
  ['PO-110', '收纳袋 · 砂岩灰', '1', '49.00'],
]
const keys = products.map(p => p[0])
const listeners = new Set<(evt: WireEvent) => void>()
const emit = (type: string, payload: unknown) => listeners.forEach(fn => fn({ type, payload }))
let recording = false, picking = false
function fp(key?: string): Fingerprint {
  return {
    schemaVersion: 1, enginePolicy: 'dom-v1',
    intent: key ? '仅识别商品 ' + key + ' 的编辑按钮' : '每件商品一个编辑按钮，排除收货信息，包含新增商品',
    scope: { origin: new URL(defaultURL).origin, roots: [], pathPrefix: '/' },
    region: { css: '[data-package]' }, units: { css: '[data-item]', unitKey: 'data-item' },
    ...(key ? { identity: { expected: key } } : {}),
    target: { cardinality: key ? 'one' : 'onePerUnit', css: ['.item-edit'],
      signals: [{ kind: 'attribute', name: 'data-op', equals: 'edit-item' }], exclude: [{ kind: 'ancestor', css: '.address-card' }] },
    verify: { coverage: key ? 'specifiedUnit' : 'eachUnit', empty: 'reject', ready: 'regionVisible' },
  }
}
export function demoAction(intent: string, key?: string) {
  if (picking && key) {
    picking = recording = false
    emit('demo.pick', false)
    emit('capture.picked', { fingerprint: fp(key), intent: fp(key).intent, candidates: [
      { name: '指定商品', fingerprint: fp(key) }, { name: '全部商品', fingerprint: fp() },
    ] })
    return true
  }
  if (recording) emit('capture.step', { action: 'click', intent, locator: fp(key), risk: key ? 'unknown' : 'read', after: [] })
  return false
}
function read(fp: Fingerprint) {
  const root = document.querySelector('.demo-goods')
  if (!root) throw Error('页面尚未就绪')
  const raw = Array.from(root.querySelectorAll(fp.target.css[0]))
  const items = raw.filter(el => el.matches('[data-op="edit-item"]')).map(el => el.closest('[data-item]')!.getAttribute('data-item')!)
    .filter(id => !fp.identity || id === fp.identity.expected)
  emit('demo.highlight', items)
  const diff = compare(fp.identity ? [fp.identity.expected] : keys, items)!
  return { count: items.length, rawCount: raw.length, decision: diff.exact ? 'matched' : 'mismatch',
    missingUnits: diff.missing, items, source: 'direct', sdkVersion: 'demo', documentEpoch: 'demo', contextRevision: 1 }
}
const fixtures: Fixture[] = [
  { id: 'baseline', name: '逐行匹配', description: '排除收货信息区域的编辑按钮', expected: keys, group: '履约订单' },
  { id: 'growth', name: '新增商品', description: '新增行应自动纳入结果', expected: [...keys, 'AD-008'], group: '履约订单' },
  { id: 'collision', name: '同数错配', description: '漏选一件商品且多选地址按钮', expected: keys, group: '履约订单' },
]
function run(id: string, fingerprint?: Fingerprint, snapshot?: { tree: SnapshotNode }) {
  const start = performance.now()
  const rows = id === 'growth' ? [...keys, 'AD-008'] : keys
  const expected = fixtures.find(f => f.id === id)?.expected || []
  const actual = snapshot ? snapshot.tree.children.map(node => node.attrs['data-item']).filter(s => s && (!fingerprint?.identity || s === fingerprint.identity.expected)) :
    id === 'collision' ? ['CB-201', 'CH-065', 'address'] : rows.slice()
  return { id, actual, expected, passed: !!compare(expected, actual)?.exact, source: 'direct', decision: 'matched', durationMs: performance.now() - start }
}
let environments = [{ id: 'demo', name: '演示环境' }]
const tasks: Task[] = []
const versions = new Map<string, Task[]>()
const samples: Sample[] = []
const runs: Run[] = []
const suites: { id: string; cases: Sample[]; results: TestResult[]; createdAt: string }[] = []
let timer = 0
function advance() {
  const r = runs[0]
  if (!r || r.status !== 'RUNNING') return
  if (r.stepNo! < r.total!) {
    r.stepNo!++
    emit('replay.progress', { ...r, message: r.steps![r.stepNo! - 1].intent })
    timer = window.setTimeout(advance, 700)
  } else {
    emit('demo.expand', true)
    const obs = read(tasks.find(t => t.id === r.taskId)!.fingerprint)
    Object.assign(r, { targetChecked: true, status: obs.decision === 'matched' ? 'SUCCEEDED' : 'FAILED', observation: obs, hitCount: obs.count })
    emit('replay.progress', { ...r })
  }
}
// The sandbox receives the same JSON commands as the desktop bridge, without touching local services.
function api({ method, path, body }: { method: string; path: string; body: any }) {
  const url = new URL(path, defaultURL)
  const [, resource, id, sub] = url.pathname.split('/')
  if (resource === 'capabilities') return { mode: 'fixture' }
  if (resource === 'pending-runs' || resource === 'repairs') return []
  if (resource === 'environments') {
    if (method === 'POST') { const env = { id: crypto.randomUUID(), name: body.name }; environments.push(env); return env }
    if (method === 'PATCH') { const env = environments.find(e => e.id === id)!; env.name = body.name; return env }
    if (method === 'DELETE') environments = environments.filter(e => e.id !== id)
    return environments
  }
  if (resource === 'ai-jobs') {
    const { operation, context } = body
    const result = operation === 'suggestIntent' ? { intent: context.intent, question: '仅限本件商品，还是包裹内所有商品？' }
      : operation === 'assessPath' ? { risks: context.steps.map((s: { intent: string }, i: number) => ({ stepNo: i + 1, risk: s.intent.includes('编辑') ? 'unknown' : 'read', reason: '本地示例规则，请人工核对' })) }
      : { candidates: context.candidates }
    return { status: 'SUCCEEDED', result: { ...result, mode: 'fixture' } }
  }
  if (resource === 'tasks') {
    if (id === 'new') {
      const key = crypto.randomUUID()
      const task = { ...body, id: key, taskId: key, revision: 1, activeRev: 1, pathDigest: key, confirmedAt: new Date().toISOString() }
      tasks.unshift(task)
      versions.set(key, [structuredClone(task)])
      return task
    }
    const task = tasks.find(t => t.id === id)
    if (sub === 'revisions' && method === 'GET') return versions.get(id)
    if (task && (sub === 'revisions' || sub === 'rollback')) {
      const rev = task.activeRev + 1
      const previous = sub === 'rollback' ? versions.get(id)?.find(v => v.activeRev === body.revision) : body
      Object.assign(task, previous, { activeRev: rev, revision: rev, confirmedAt: new Date().toISOString() })
      versions.get(id)!.unshift(structuredClone(task))
      return task
    }
    if (sub === 'schedule' && task) { task.schedule = body; return body }
    return tasks.filter(t => t.envId === url.searchParams.get('envId'))
  }
  if (resource === 'grants') {
    const task = tasks.find(t => t.id === body.taskId)
    const grantId = crypto.randomUUID()
    if (task && body.mode === 'schedule') task.grants = [{ id: grantId, mode: 'schedule', state: 'ACTIVE' }]
    if (id) for (const t of tasks) t.grants = t.grants?.filter(g => g.id !== id)
    return { grantId }
  }
  if (resource === 'runs') return id ? runs.find(r => r.runId === id) : runs.filter(r => r.taskId === url.searchParams.get('taskId'))
  if (resource === 'cases') {
    const item = samples.find(c => c.id === id)
    if (method === 'POST') {
      const sample = { ...body, id: id || crypto.randomUUID(), version: (item?.version || 0) + 1 }
      const stored = { ...sample, versions: [...(item?.versions || []), sample] }
      if (item) Object.assign(item, stored)
      else samples.push(stored)
      return stored
    }
    return item || samples
  }
  if (resource === 'suites') {
    if (method === 'POST' && !id) {
      const entry = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), cases: samples.filter(c => body.caseIds.includes(c.id)), results: [] }
      suites.unshift(entry)
      return entry
    }
    const suite = suites.find(s => s.id === id)
    if (sub === 'results') suite?.results.push(body)
    return suite || suites
  }
  throw Error('此功能请在桌面客户端中使用')
}
export const demoBridge: StudioBridge = {
  subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn) } },
  async request(method, payload: any = {}) {
    switch (method) {
      case 'api': return structuredClone(api(payload))
      case 'workspace.set': emit('demo.highlight', []); emit('demo.block', false); break
      case 'capture.start': recording = true; break
      case 'capture.stop': recording = false; break
      case 'capture.pick': case 'capture.cancel': picking = method === 'capture.pick'; emit('demo.pick', picking); break
      case 'matcher.clear': emit('demo.highlight', []); break
      case 'matcher.preview': return read(payload.fingerprint)
      case 'matcher.block': if (payload.enabled) read(payload.fingerprint); else emit('demo.highlight', []); emit('demo.block', payload.enabled); break
      case 'capture.snapshot': return { count: 4, truncated: false, sdkVersion: 'demo', tree: { tag: 'section', attrs: {}, children: keys.map(key => ({ tag: 'div', attrs: { 'data-item': key }, children: [] })) } }
      case 'replay.start': {
        const task = tasks.find(t => t.id === payload.taskId)!
        const runId = crypto.randomUUID()
        runs.unshift({ ...payload, runId, stepNo: 0, total: task.steps.length, steps: task.steps, status: 'RUNNING', revision: task.activeRev, startedAt: new Date().toISOString() })
        timer = window.setTimeout(advance, 700)
        return { runId }
      }
      case 'replay.pause': case 'replay.resume': case 'replay.stop': {
        clearTimeout(timer)
        runs[0].status = method === 'replay.stop' ? 'CANCELLED' : method === 'replay.pause' ? 'PAUSED' : 'RUNNING'
        emit('replay.progress', { ...runs[0] })
        if (method === 'replay.resume') timer = window.setTimeout(advance, 500)
        break
      }
      case 'testing.list': return fixtures
      case 'testing.run': return payload.snapshot ? run('snapshot', payload.fingerprint, payload.snapshot) : payload.caseIds.map((id: string) => run(id))
    }
    return { ok: true }
  },
}
