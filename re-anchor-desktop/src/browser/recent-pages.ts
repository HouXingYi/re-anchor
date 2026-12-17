/**
 * @file 环境最近浏览页面加密存储模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 按「当前账号作用域 + 工作区环境 ID」分别维护最近一次访问的合法网页地址与标题：
 * - 内存中做即时缓存，避免高频读取磁盘；
 * - 磁盘端使用系统密钥链（`safeStorage`）加密，并通过按文件路径串行的原子临时文件重命名写入，防止并发切号或快速跳转写坏文件。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程。
 * - 上游调用方：`browser/window-pages.ts`（在收到 `view.visited` 时调用 `remember()`，在起始页请求 `view.recent` 时调用 `read()`）。
 * - 下游依赖：`app/account.ts`（`encryptedStorage()`）、`shared/common.ts`（`address()` URL 校验）、Electron `app` / `safeStorage`。
 */
import { app, safeStorage } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { encryptedStorage } from '../app/account'
import { address } from '../shared/common'

/** 单条最近浏览页面记录。 */
export type RecentPage = { url: string; title: string }

/** 按目标密文文件路径索引的串行写入队列，确保同一文件的异步落盘与读取按序执行。 */
const pending = new Map<string, Promise<void>>()

/**
 * 将针对同一文件的磁盘操作串行入队，即使跨账号切换或连续跳转也不会产生并发写冲突。
 * @param file 目标密文文件绝对路径。
 * @param operation 需要串行执行的异步文件操作。
 * @returns 当前入队任务的 Promise。
 */
function enqueue(file: string, operation: () => Promise<void>) {
  const task = (pending.get(file) ?? Promise.resolve()).then(operation).catch(() => {})
  pending.set(file, task)
  void task.then(() => {
    if (pending.get(file) === task) pending.delete(file)
  })
  return task
}

/**
 * 绑定到单个账号存储作用域的最近浏览页面管理器。
 */
export class RecentPages {
  private readonly dir: string
  private readonly memory = new Map<string, RecentPage>()

  /**
   * 构造指定账号作用域下的最近浏览记录管理器。
   * @param scope 当前登录账号的存储隔离前缀（由 `account.storageScope()` 提供）。
   */
  constructor(scope: string) {
    this.dir = join(app.getPath('userData'), scope, 'recent-pages')
  }

  /** 根据环境 ID 生成 SHA-256 命名的密文文件路径。 */
  private file(env: string) {
    return join(this.dir, createHash('sha256').update(env).digest('hex') + '.bin')
  }

  /**
   * 读取指定工作区环境的最近浏览页面（优先命中内存缓存，未命中时等待落盘队列后解密磁盘记录）。
   * @param env 工作区环境 ID。
   * @returns 最近访问的合法 `{ url, title }`；不存在、无法解密或 URL 非法时返回 `undefined`。
   */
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
      // 缺失或无法解密的本地记录等价于全新环境，静默忽略即可。
    }
  }

  /**
   * 记录指定工作区环境的最新浏览页面，并异步加密写入磁盘。
   * 写入采用「写随机临时文件 -> 原子 rename 覆盖 -> finally 清理残余临时文件」策略，防半写损坏。
   * @param env 工作区环境 ID。
   * @param value 已校验过的页面地址与标题。
   */
  remember(env: string, value: RecentPage) {
    const old = this.memory.get(env)
    if (old?.url === value.url && old.title === value.title) return
    this.memory.set(env, value)
    const file = this.file(env)
    void enqueue(file, async () => {
      // 若排队期间内存已有更新值或系统加密存储不可用，则跳过本次过期落盘。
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
}
