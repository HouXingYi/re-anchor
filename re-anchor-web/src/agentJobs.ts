import { api } from './bridge'
import type { AIResult } from './contracts'

const JOB_POLL_INTERVAL_MS = 550
const JOB_TIMEOUT_MS = 36_000

type Job = {
  id: string
  jobId: string
  turn: number
  mode?: string
  status: string
  result?: AIResult
  errorCode?: string
}

type Operation = 'suggestIntent' | 'compileIntent' | 'repair' | 'assessPath'
interface JobOptions {
  signal?: AbortSignal
  runId?: string
  prior?: AIResult
}

export async function ask(
  operation: Operation,
  context: unknown,
  { signal, runId, prior }: JobOptions = {},
): Promise<AIResult> {
  const start = performance.now()
  const previous = prior?.job
  let job =
    previous?.operation === operation
      ? await api<Job>('/ai-jobs/' + previous.id + '/turns', 'POST', {
          turn: previous.turn,
          context,
          ...(previous.toolCallId ? { toolCallId: previous.toolCallId } : {}),
        })
      : await api<Job>('/ai-jobs', 'POST', { operation, context, ...(runId ? { runId } : {}) })
  const path = '/ai-jobs/' + (job.jobId || job.id)
  while (['RUNNING', 'QUEUED', 'PENDING'].includes(job.status)) {
    if (signal?.aborted || performance.now() - start > JOB_TIMEOUT_MS) {
      void api(path + '/cancel', 'POST', {}).catch(() => {})
      throw Error(signal?.aborted ? '已取消分析' : '分析超时，当前草稿已保留')
    }
    await new Promise((resolve) => window.setTimeout(resolve, JOB_POLL_INTERVAL_MS))
    job = await api<Job>(path)
  }
  if (!job.result) throw Error(job.errorCode || '暂时无法获得建议，请继续手动调整')
  const waiting = ['WAITING_USER', 'WAITING_PREVIEW'].includes(job.status)
  return {
    ...job.result,
    mode: job.result.mode || job.mode,
    job: waiting
      ? { id: job.jobId || job.id, operation, turn: job.turn, toolCallId: job.result.toolCallId }
      : undefined,
  }
}
