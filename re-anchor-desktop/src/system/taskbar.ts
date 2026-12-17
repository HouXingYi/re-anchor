/**
 * @file Windows 任务栏图标与固定重启属性模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 根据图标文件内容的 SHA-256 摘要，在 `userData/icons` 下生成内容寻址的 `.ico` 副本，
 * 并构造 `BrowserWindow.setAppDetails()` 所需的任务栏元数据，避免 Windows 图标缓存陈旧导致更新图标不生效。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程。
 * - 上游调用方：`app/studio.ts` 在 Windows 平台初始化工作台主窗口时调用。
 * - 下游依赖：`shared/common.ts`（统一 `appId`）、Node.js 加密与文件系统模块。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appId } from '../shared/common'

/**
 * 生成 Windows 任务栏 `setAppDetails` 配置并同步内容寻址图标文件。
 * Windows 会缓存相同路径的图标。只给任务栏使用按内容命名的副本，
 * 保持应用 ID 和窗口分组稳定，无需清理系统图标缓存。
 *
 * @param source 原始 `.ico` 图标源文件路径。
 * @param userData Electron `app.getPath('userData')` 目录路径。
 * @param executable 当前主进程可执行文件路径（`process.execPath`）。
 * @param developmentPath 开发模式下的应用路径（`app.getAppPath()`），打包态不传。
 * @returns 可直接传入 `BrowserWindow.setAppDetails()` 的配置对象。
 */
export function taskbarDetails(
  source: string,
  userData: string,
  executable: string,
  developmentPath?: string,
) {
  const icon = readFileSync(source)
  // 用图标内容哈希前 16 位作为文件名后缀：图标不变时路径稳定，更新图标后自动换新路径绕过 Windows 缓存。
  const version = createHash('sha256').update(icon).digest('hex').slice(0, 16)
  const directory = join(userData, 'icons')
  const appIconPath = join(directory, 're-anchor-' + version + '.ico')
  mkdirSync(directory, { recursive: true })
  if (!existsSync(appIconPath) || !readFileSync(appIconPath).equals(icon)) {
    writeFileSync(appIconPath, icon)
  }
  return {
    appId,
    appIconPath,
    appIconIndex: 0,
    relaunchDisplayName: 'Re:Anchor',
    relaunchCommand: developmentPath ? `"${executable}" "${developmentPath}"` : `"${executable}"`,
  }
}
