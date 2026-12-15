import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appId } from './common'

/** Windows 会缓存相同路径的图标。只给任务栏使用按内容命名的副本，
 * 保持应用 ID 和窗口分组稳定，无需清理系统图标缓存。 */
export function taskbarDetails(
  source: string,
  userData: string,
  executable: string,
  developmentPath?: string,
) {
  const icon = readFileSync(source)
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
