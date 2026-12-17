/**
 * @file 开发模式判定与客户端热重启恢复模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 1. 判定当前是否处于本机热开发模式（`development`），并据此解析静态图标资源目录 `assets`（开发态读 `re-anchor-web/public`，生产态读 `re-anchor-web/dist`）。
 * 2. 支持开发模式下通过 `Ctrl+Shift+R` 或 CLI 触发客户端确认重启（退出码 `42` 通知 `deploy/dev.mjs` 重新拉起），
 *    并在重启前加密暂存当前浏览位置（60 秒内一次性有效），避免普通退出保留浏览历史。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程。
 * - 上游调用方：`main.ts`、`app/studio.ts`（重启客户端与 `view.resume` 消费恢复位置）、`system/tray.ts`（读取图标路径）。
 * - 下游依赖：`app/account.ts`（加密存储能力与当前账号作用域）、`shared/common.ts`（根目录 `root`）、Electron `dialog` / `safeStorage`。
 */
import { app, dialog, safeStorage, type BrowserWindow } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { encryptedStorage, storageScope } from './account'
import { root } from '../shared/common'

/** 是否处于本地热开发模式（未打包、显式开启 `RA_DEV=1` 且非冒烟测试进程）。 */
export const development =
  !app?.isPackaged && process.env.RA_DEV === '1' && !process.argv.includes('--ra-smoke')

/** 应用图标等公共静态资产目录：开发态指向前端 `public/`，生产态指向构建产物 `dist/`。 */
export const assets = join(root, 're-anchor-web', development ? 'public' : 'dist')

/** 开发重启期间临时保存的浏览页面定位信息。 */
export type Location = { env: string; url: string }

/** 获取开发重启一次性加密恢复文件的磁盘路径。 */
const restartFile = () => join(app.getPath('userData'), 'dev-restart.bin')

/**
 * 读取并立即销毁开发重启暂存的浏览位置记录。
 * 仅显式开发重启才会写入恢复 URL，常规启动绝不保留浏览历史；且限制为同一账号且 60 秒内有效。
 * @returns 有效且未过期的恢复定位对象；无效、过期或非开发模式返回 `undefined`。
 */
export async function consumeLocation(): Promise<Location | undefined> {
  if (!development || !existsSync(restartFile())) return
  try {
    const record = JSON.parse(
      (await safeStorage.decryptStringAsync(readFileSync(restartFile()))).result,
    )
    if (record.scope === storageScope() && Date.now() - record.at < 60000) return record.location
  } catch {
    // 系统密钥链不可用时不应阻塞正常的客户端启动。
  } finally {
    // 无论读取是否成功都立即删除，确保恢复记录只会被消费一次。
    rmSync(restartFile(), { force: true })
  }
}

let prompting = false

/**
 * 在开发模式下向用户弹出确认框，确认后加密记录当前页面并以退出码 `42` 退出，由外部开发守护进程重建并拉起新客户端。
 * @param win 工作台主窗口实例，作为模态确认框的父窗口。
 * @param location 可选的当前浏览环境与 URL，用于重启后自动恢复。
 */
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
    // 约定退出码 42 表示请求 dev.mjs 监督器重新启动桌面客户端，而保持后端服务继续运行。
    app.exit(42)
  } finally {
    prompting = false
  }
}
