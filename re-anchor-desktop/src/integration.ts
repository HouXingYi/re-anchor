import { BrowserWindow } from 'electron'
import assert = require('node:assert/strict')
import { randomUUID } from 'node:crypto'
import { Page } from './browser'
import { BrowserProfile } from './profile'
import { api, Input, until } from './common'
import { baseline, startFixtures, runCases, scenarios } from './lab'
import { Replay } from './replay'
import { recordPath } from './smoke'

// Explicitly require a disposable service. The normal smoke command never writes business data.
export async function integrate() {
  assert.equal(process.env.RA_ALLOW_TEST_DATA, '1', '需要独立的临时数据库和 RA_ALLOW_TEST_DATA=1')
  const cap = await api('/capabilities')
  assert.equal(cap.mode, 'fixture', '只允许固定测试模型')
  const env = await api('/environments', 'POST', { name: '联调-' + randomUUID().slice(0, 8) })
  const site = await startFixtures(0)
  const profile = new BrowserProfile(env.id)
  const win = new BrowserWindow({ show: false, width: 1250, height: 1100 })
  try {
    await profile.open()
    const events: Input[] = []
    const create = async (readonly: boolean) => {
      const page = new Page(profile, readonly, (type, payload) => events.push({ type, payload }))
      win.contentView.addChildView(page.view)
      page.view.setBounds({ x: 0, y: 0, width: 1170, height: 1050 })
      await page.bind(site.origin)
      return page
    }
    const page = await create(false)
    const steps = await recordPath(page, events)
    const fingerprint = baseline(site.origin, 'baseline')
    const evidence = await page.command('matcher.preview', { fingerprint })
    assert.equal(evidence.count, 3)
    const sample = await page.command('capture.snapshot', { fingerprint })
    const task = await api('/tasks/new/revisions', 'POST', {
      name: '联调 · 逐行编辑',
      envId: env.id,
      steps,
      startUrl: site.origin + '/',
      fingerprint,
      confirmed: true,
      parentRevision: null,
      evidence: {
        decision: evidence.decision,
        hitCount: evidence.count,
        documentId: evidence.documentEpoch,
        contextRevision: evidence.contextRevision,
        sdkVersion: evidence.sdkVersion,
      },
    })
    assert.equal(task.activeRev, 1)
    const job = await api('/ai-jobs', 'POST', {
      operation: 'compileIntent',
      context: {
        intent: fingerprint.intent,
        scope: 'onePerUnit',
        candidates: [{ ref: 'c1', name: '每行一个', cardinality: 'onePerUnit' }],
      },
    })
    const result = await until(async () => {
      const j = await api('/ai-jobs/' + job.jobId)
      if (j.status === 'FAILED') throw Error(j.errorCode)
      return j.result || undefined
    })
    assert.equal(result.candidates[0].ref, 'c1')
    await assert.rejects(
      api('/ai-jobs', 'POST', { operation: 'suggestIntent', context: { cookie: 'sample' } }),
    )
    console.log('Java、Python、持久化、敏感字段拒绝通过')
    const saved = await api('/cases', 'POST', {
      name: '联调现场 ' + env.id.slice(0, 8),
      expected: ['CB-201', 'CH-065', 'PO-110'],
      source: 'snapshot',
      snapshot: sample,
      fingerprint,
      actual: evidence.items,
      steps,
    })
    assert.ok(saved.id)
    const read = await api('/cases/' + saved.id)
    assert.equal(read.id, saved.id)
    const grant = await api('/grants', 'POST', {
      taskId: task.taskId,
      confirmed: true,
      mode: 'once',
      pathDigest: task.pathDigest,
    })
    const all: Input[] = []
    let active: Page | undefined
    const runner = new Replay(
      async () => {
        if (active) {
          win.contentView.removeChildView(active.view)
          active.close()
        } else win.contentView.removeChildView(page.view)
        const view = (active = await create(true))
        assert.notEqual(view.tab, page.tab)
        return view
      },
      (type, progress) => {
        if (type === 'replay.progress') all.push(progress as Input)
      },
    )
    const start = { taskId: task.taskId, grantId: grant.grantId, expectedRev: 1 }
    await assert.rejects(runner.start(start))
    runner.set('replay')
    const { runId } = await runner.start(start)
    assert.throws(() => runner.set('browse'))
    await until(() => (runner.busy ? undefined : true), 45000)
    const final = all.at(-1)!
    console.log(
      '运行记录',
      all.map((p) => [p.stepNo, p.status, p.message]),
    )
    assert.equal(final.status, 'SUCCEEDED')
    const entry = await api('/runs/' + runId)
    assert.equal(entry.hitCount, 3)
    assert.equal(entry.stepEvents.length, 7)
    assert.ok(entry.stepEvents.every((event: Input) => event.status === 'VERIFIED'))
    await assert.rejects(runner.start(start))
    console.log('授权互斥、七步回放、后置核验、授权防重用通过')
    // A changed fixture persists across same-profile page loads without changing a task's URL.
    await page.wc.executeJavaScript("localStorage.setItem('fixtureVersion','redesign')")
    runner.set('browse')
    await runner.poll()
    await api('/grants', 'POST', {
      taskId: task.taskId,
      mode: 'schedule',
      pathDigest: task.pathDigest,
      confirmed: true,
    })
    const past = new Date(Date.now() - 107 * 86400000).toISOString().slice(0, 19)
    const schedule = '/tasks/' + task.taskId + '/schedule'
    await api(schedule, 'PUT', {
      enabled: true,
      zone: 'Asia/Shanghai',
      cadence: 'monthly',
      anchor: past,
    })
    const due = (await api('/pending-runs')).filter((p: Input) => p.taskId === task.taskId)
    assert.equal(due.length, 1)
    assert.equal(due[0].blockedReason, 'WAITING_REPLAY')
    runner.set('replay')
    await runner.poll()
    await until(() => (runner.busy ? undefined : true), 45000)
    const issue = all.at(-1)!
    assert.equal(issue.status, 'FAILED')
    assert.equal(issue.observation.decision, 'mismatch')
    assert.equal(issue.trigger, 'schedule')
    assert.ok(!(await api('/pending-runs')).some((p: Input) => p.taskId === task.taskId))
    await api(schedule, 'PUT', { enabled: false, zone: 'Asia/Shanghai', cadence: 'monthly' })
    const proposed = await active!.command('matcher.propose', { fingerprint })
    assert.ok(proposed.candidates.length, '强改版应提供至少一个保留原身份和意图的方案')
    const repairJob = await api('/ai-jobs', 'POST', {
      runId: issue.runId,
      operation: 'repair',
      context: {
        intent: fingerprint.intent,
        scope: fingerprint.target.cardinality,
        reasonCode: issue.reasonCode,
        candidates: proposed.candidates.map((c: Input, i: number) => ({
          ref: 'c' + i,
          name: c.name,
          cardinality: c.fingerprint.target.cardinality,
        })),
      },
    })
    const advice = await until(async () => {
      const j = await api('/ai-jobs/' + repairJob.jobId)
      if (j.status === 'FAILED') throw Error(j.errorCode)
      return j.result || undefined
    })
    const replacement = proposed.candidates[Number(advice.candidates[0].ref.slice(1))].fingerprint
    const proof = await active!.command('matcher.preview', { fingerprint: replacement })
    assert.equal(proof.count, 3)
    const repair = await api('/repairs', 'POST', {
      runId: issue.runId,
      positionKey: 'target',
      fingerprint: replacement,
      objectExists: true,
      contextComplete: true,
      localRecoveryFailed: true,
      diff: { before: fingerprint.target.css, after: replacement.target.css },
    })
    const decisions = '/repairs/' + repair.id + '/decisions'
    const accept = { decision: 'accept', confirmed: true }
    await assert.rejects(api(decisions, 'POST', accept))
    await runner.start({ taskId: task.taskId, repairId: repair.id, confirmed: true })
    await until(() => (runner.busy ? undefined : true), 45000)
    assert.equal(all.at(-1)?.status, 'SUCCEEDED')
    await api(decisions, 'POST', accept)
    assert.equal((await api('/tasks/' + task.taskId)).activeRev, 2)
    const rolled = await api('/tasks/' + task.taskId + '/rollback', 'POST', {
      revision: 1,
      expectedRev: 2,
      confirmed: true,
    })
    assert.equal(rolled.activeRev, 3)
    assert.deepEqual(rolled.fingerprint, fingerprint)
    console.log('月度等待与合并、强改版、AI 方案、本地高亮、完整复验、确认发布 V2、回退为 V3 通过')
    const rows = await runCases(site.origin, { caseIds: scenarios.map((c) => c.id) })
    assert.ok(Array.isArray(rows))
    console.log(
      '场景对照',
      rows.map((r: Input) => [r.id, r.decision, r.source, r.passed]),
    )
    assert.equal(rows.find((row) => row.id === 'baseline')?.passed, true)
    assert.equal(rows.find((row) => row.id === 'redesign')?.passed, false)
  } finally {
    profile.close()
    win.destroy()
    site.close()
  }
}
