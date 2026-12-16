import { app, dialog, safeStorage, type BrowserWindow } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { encryptedStorage, storageScope } from './account'
import { root } from './common'

export const development =
  !app?.isPackaged && process.env.RA_DEV === '1' && !process.argv.includes('--ra-smoke')
export const assets = join(root, 're-anchor-web', development ? 'public' : 'dist')
export type Location = { env: string; url: string }
const restartFile = () => join(app.getPath('userData'), 'dev-restart.bin')

// Only an explicit development restart restores a URL. Never keep a browsing history.
export async function consumeLocation(): Promise<Location | undefined> {
  if (!development || !existsSync(restartFile())) return
  try {
    const record = JSON.parse(
      (await safeStorage.decryptStringAsync(readFileSync(restartFile()))).result,
    )
    if (record.scope === storageScope() && Date.now() - record.at < 60000) return record.location
  } catch {
    // An unavailable OS keychain should not prevent an ordinary start.
  } finally {
    rmSync(restartFile(), { force: true })
  }
}

let prompting = false
export async function restart(win: BrowserWindow, location?: Location) {
  if (!development || prompting || win.isDestroyed()) return
  prompting = true
  try {
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      title: 'Re:Anchor 开发模式',
      message: '加载最新构建并重启客户端？',
      detail: '仅重启客户端。未保存的草稿、表单和弹窗会丢失。重启后将尝试重新打开浏览页网址。',
      buttons: ['取消', '重启客户端'],
      cancelId: 0,
      defaultId: 0,
    })
    if (response !== 1) return
    if (location && (await encryptedStorage())) {
      const record = { scope: storageScope(), at: Date.now(), location }
      writeFileSync(restartFile(), await safeStorage.encryptStringAsync(JSON.stringify(record)))
    }
    app.exit(42)
  } finally {
    prompting = false
  }
}
