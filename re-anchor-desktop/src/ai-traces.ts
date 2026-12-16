import { randomUUID } from 'node:crypto'
import { readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { ModelCall, TraceEntry, TraceList, Review } from '../../contracts/policy'
import { networkReason } from './model-failure'

const operations = new Set(['configure', 'capture', 'repair', 'test', 'blind'])
const maxRecords = 100
const noStorage = '调用记录暂时只保存在内存中。请检查本机用户目录的写入权限。'

function clean(value: unknown, limit = 240) {
  if (typeof value !== 'string') return undefined
  return value
    .replace(/(?:sk-[\w-]{8,}|Bearer\s+[^\s"]+|data:image\/[^;]+;base64,[\w/+=]+)/gi, '[已隐藏]')
    .slice(0, limit)
}
function number(value: unknown) {
  return typeof value === 'number' && value >= 0 && Number.isSafeInteger(value) ? value : undefined
}

// Accept only known metadata. Never serialize request headers, page evidence or exception bodies.
export function decodeTrace(header: string | null): ModelCall | undefined {
  if (!header || header.length > 5120 || !/^[\w-]+=*$/.test(header)) return
  try {
    const info = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))
    if (!['external', 'fixture', 'off'].includes(info.mode) || typeof info.attempted !== 'boolean')
      return
    return {
      provider: clean(info.provider, 60) ?? '',
      mode: info.mode,
      model: clean(info.model, 120) ?? '',
      attempted: info.attempted,
      elapsedMs: number(info.elapsedMs) ?? 0,
      httpStatus: number(info.httpStatus),
      connectionRetries:
        info.connectionRetries === 0 || info.connectionRetries === 1
          ? info.connectionRetries
          : undefined,
      networkError: networkReason(info.networkError),
      requestId: clean(info.requestId),
      completionId: clean(info.completionId),
      inputTokens: number(info.inputTokens),
      outputTokens: number(info.outputTokens),
      content: clean(info.content, 4096),
      truncated: info.truncated === true,
      errorCode: clean(info.errorCode, 90),
    }
  } catch {
    return
  }
}

export class TraceLog {
  private records: TraceEntry[] = []
  private path?: string
  private queue = Promise.resolve()
  private warning?: string

  reset() {
    this.path = undefined
    this.records = []
    this.warning = undefined
  }
  async open(dir: string) {
    await this.queue
    this.reset()
    this.path = join(dir, 'ai-calls.json')
    try {
      const entries = JSON.parse(await readFile(this.path, 'utf8'))
      if (!Array.isArray(entries)) throw Error()
      this.records = entries
        .filter((row) => row && typeof row.id === 'string' && operations.has(row.operation))
        .slice(0, maxRecords)
        .map((row) => (row.status === 'pending' ? { ...row, status: 'interrupted' } : row))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.warning = '无法读取之前的调用记录。'
    }
  }

  list(): TraceList {
    return { records: this.records, warning: this.warning }
  }
  begin(operation: TraceEntry['operation']) {
    const entry: TraceEntry = {
      id: randomUUID(),
      operation: operations.has(operation) ? operation : 'configure',
      startedAt: new Date().toISOString(),
      status: 'pending',
    }
    this.records.unshift(entry)
    this.records.length = Math.min(maxRecords, this.records.length)
    void this.save()
    return entry
  }
  finish(entry: TraceEntry, call?: ModelCall, error?: string) {
    entry.durationMs = Math.max(0, Date.now() - Date.parse(entry.startedAt))
    entry.status = error ? 'failed' : 'ok'
    entry.modelCall = call
    entry.error = clean(error)
    return this.save()
  }
  review(id: string | undefined, verdict: Review['verdict'], reason: string) {
    if (!id || !['accepted', 'rejected', 'skipped'].includes(verdict)) return
    const entry = this.records.find((record) => record.id === id)
    if (!entry || entry.status !== 'ok') return
    entry.review = { verdict, reason: clean(reason, 360) || '' }
    return this.save()
  }
  clear() {
    this.records = []
    return this.save()
  }
  // Serialize updates from concurrent analyses. A disk failure must not turn a
  // successful model response into a failed (and potentially repeated) call.
  private save() {
    const file = this.path
    if (!file) return Promise.resolve()
    const records = this.records
    this.queue = this.queue.then(async () => {
      const temp = file + '.tmp'
      try {
        await writeFile(temp, JSON.stringify(records), { mode: 0o600 })
        await rename(temp, file)
        this.warning = undefined
      } catch {
        this.warning = noStorage
        await unlink(temp).catch(() => {})
      }
    })
    return this.queue
  }
}
export const traces = new TraceLog()
