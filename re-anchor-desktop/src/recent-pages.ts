import { app, safeStorage } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { encryptedStorage } from './account'
import { address } from './common'

export type RecentPage = { url: string; title: string }
const pending = new Map<string, Promise<void>>()

// Each environment keeps one local record. Queue disk operations across login switches.
function enqueue(file: string, operation: () => Promise<void>) {
  const task = (pending.get(file) ?? Promise.resolve()).then(operation).catch(() => {})
  pending.set(file, task)
  void task.then(() => {
    if (pending.get(file) === task) pending.delete(file)
  })
  return task
}

export class RecentPages {
  private readonly dir: string
  private readonly memory = new Map<string, RecentPage>()

  constructor(scope: string) {
    this.dir = join(app.getPath('userData'), scope, 'recent-pages')
  }

  private file(env: string) {
    return join(this.dir, createHash('sha256').update(env).digest('hex') + '.bin')
  }

  async read(env: string) {
    const cached = this.memory.get(env)
    if (cached) return cached
    const file = this.file(env)
    await pending.get(file)
    try {
      if (!(await encryptedStorage())) return
      const { result } = await safeStorage.decryptStringAsync(await readFile(file))
      const record = JSON.parse(result) as RecentPage
      return this.memory.get(env) ?? { url: address(record.url), title: String(record.title) }
    } catch {
      // A missing or unreadable local record is equivalent to a fresh environment.
    }
  }

  remember(env: string, value: RecentPage) {
    const old = this.memory.get(env)
    if (old?.url === value.url && old.title === value.title) return
    this.memory.set(env, value)
    const file = this.file(env)
    void enqueue(file, async () => {
      if (this.memory.get(env) !== value || !(await encryptedStorage())) return
      const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value))
      await mkdir(this.dir, { recursive: true })
      const temporary = file + '.' + randomUUID()
      try {
        await writeFile(temporary, encrypted, { mode: 0o600 })
        await rename(temporary, file)
      } finally {
        await rm(temporary, { force: true })
      }
    })
  }

  async clear(env: string) {
    this.memory.delete(env)
    const file = this.file(env)
    await enqueue(file, () => rm(file, { force: true }))
  }
}
