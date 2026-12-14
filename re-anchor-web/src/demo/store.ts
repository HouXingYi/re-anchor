import type { Step, Schedule, Task, Run, AIResult, Sample, TestResult } from '../contracts'
import { defaultURL } from '../studio/navigation'

/** Development-only data. Reloading the page resets all state. */
export interface ApiRequest {
  method: string
  path: string
  body: unknown
}

interface JobInput {
  operation: string
  context: { intent: string; steps: Step[]; candidates: AIResult['candidates'] }
}

function suggest({ operation, context }: JobInput): AIResult {
  switch (operation) {
    case 'suggestIntent':
      return { intent: context.intent, question: '仅限本件商品，还是包裹内所有商品？' }
    case 'assessPath':
      return {
        risks: context.steps.map((step, index) => ({
          stepNo: index + 1,
          risk: step.intent.includes('编辑') ? 'unknown' : 'read',
          reason: '本地示例规则，请人工核对',
        })),
      }
    default:
      return { candidates: context.candidates }
  }
}

export class DemoStore {
  private environments = [{ id: 'demo', name: '演示环境' }]
  private tasks: Task[] = []
  private versions = new Map<string, Task[]>()
  private samples: Sample[] = []
  private suites: { id: string; cases: Sample[]; results: TestResult[]; createdAt: string }[] = []
  readonly runs: Run[] = []

  task(id: string) {
    const task = this.tasks.find((entry) => entry.id === id)
    if (!task) throw Error('未找到演示任务')
    return task
  }
  private environment(method: string, id: string, body: { name: string }) {
    if (method === 'POST') {
      const env = { id: crypto.randomUUID(), name: body.name }
      this.environments.push(env)
      return env
    }
    if (method === 'PATCH') {
      const env = this.environments.find((item) => item.id === id)
      if (!env) throw Error('未找到演示环境')
      env.name = body.name
      return env
    }
    if (method === 'DELETE') this.environments = this.environments.filter((env) => env.id !== id)
    return this.environments
  }
  private revise(id: string, content: Task) {
    const key = id === 'new' ? crypto.randomUUID() : id
    const previous = id === 'new' ? undefined : this.task(id)
    const revision = (previous?.activeRev || 0) + 1
    const next = {
      ...previous,
      ...content,
      id: key,
      taskId: key,
      activeRev: revision,
      revision,
      pathDigest: key,
      confirmedAt: new Date().toISOString(),
    }
    if (previous) Object.assign(previous, next)
    else this.tasks.unshift(next)
    this.versions.set(key, [structuredClone(next), ...(this.versions.get(key) || [])])
    return next
  }
  private setGrant(id: string, { taskId, mode }: { taskId: string; mode: string }) {
    const grantId = crypto.randomUUID()
    if (mode === 'schedule') this.task(taskId).grants = [{ id: grantId, mode, state: 'ACTIVE' }]
    if (id)
      for (const task of this.tasks) task.grants = task.grants?.filter((item) => item.id !== id)
    return { grantId }
  }
  private saveSample(id: string, body: Sample) {
    const item = this.samples.find((sample) => sample.id === id)
    const sample = { ...body, id: id || crypto.randomUUID(), version: (item?.version || 0) + 1 }
    const stored = { ...sample, versions: [...(item?.versions || []), sample] }
    if (item) Object.assign(item, stored)
    else this.samples.push(stored)
    return stored
  }
  private createSuite({
    caseIds,
    versions,
  }: {
    caseIds: string[]
    versions?: Record<string, number>
  }) {
    const cases = this.samples
      .filter((sample) => caseIds.includes(sample.id))
      .map(
        (sample) =>
          sample.versions?.find((item) => item.version === versions?.[sample.id]) || sample,
      )
    const suite = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      cases: structuredClone(cases),
      results: [],
    }
    this.suites.unshift(suite)
    return suite
  }
  request({ method, path, body }: ApiRequest) {
    const url = new URL(path, defaultURL)
    const [, resource, id, sub] = url.pathname.split('/')
    switch (resource) {
      case 'capabilities':
        return { mode: 'fixture' }
      case 'pending-runs':
      case 'repairs':
        return []
      case 'ai-jobs':
        return { status: 'SUCCEEDED', result: { ...suggest(body as JobInput), mode: 'fixture' } }
      case 'environments':
        return this.environment(method, id, body as { name: string })
      case 'grants':
        return this.setGrant(id, body as { taskId: string; mode: string })
      case 'tasks': {
        if (!id) return this.tasks.filter((task) => task.envId === url.searchParams.get('envId'))
        if (sub === 'revisions')
          return method === 'GET' ? this.versions.get(id) : this.revise(id, body as Task)
        if (sub === 'rollback') {
          const revision = (body as { revision: number }).revision
          const prior = this.versions.get(id)?.find((item) => item.revision === revision)
          if (!prior) throw Error('未找到历史版本')
          return this.revise(id, prior)
        }
        if (sub === 'schedule') this.task(id).schedule = body as Schedule
        return this.task(id)
      }
      case 'runs':
        return id
          ? this.runs.find((run) => run.runId === id)
          : this.runs.filter((run) => run.taskId === url.searchParams.get('taskId'))
      case 'cases': {
        if (method === 'POST') return this.saveSample(id, body as Sample)
        return id ? this.samples.find((item) => item.id === id) : this.samples
      }
      case 'suites': {
        if (method === 'POST' && !id) return this.createSuite(body as { caseIds: string[] })
        if (!id) return this.suites
        const suite = this.suites.find((item) => item.id === id)
        if (sub === 'results') suite?.results.push(body as TestResult)
        return suite
      }
      default:
        throw Error('此功能请在桌面客户端中使用')
    }
  }
}
