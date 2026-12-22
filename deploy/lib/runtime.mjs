import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { desktopDirectory, root } from './paths.mjs'

export const runtimeHome = join(root, '.local', 'kernel')
export function executable(dir, platform) {
  return platform === 'darwin'
    ? join(dir, 'Electron.app', 'Contents', 'MacOS', 'Electron')
    : join(dir, 'electron.exe')
}

export function selectedRuntime(home, version, platform, arch, override) {
  if (!['win32', 'darwin'].includes(platform)) return
  const active = join(home, 'active.txt')
  let dir = override
  if (!dir && existsSync(active)) {
    const id = readFileSync(active, 'utf8').trim()
    const prefix = version + '-' + platform + '-' + arch + '-'
    const legacy =
      platform === 'win32' &&
      arch === 'x64' &&
      id.startsWith(version + '-') &&
      /^[a-f0-9]{32}$/.test(id.slice(version.length + 1))
    if (!legacy && !(id.startsWith(prefix) && /^[a-f0-9]{32}$/.test(id.slice(prefix.length))))
      throw Error('内核版本或平台不匹配，请运行 pnpm kernel:build')
    dir = join(home, id)
  }
  if (!dir) return
  const binary = executable(dir, platform)
  if (existsSync(binary)) return binary
  // 明确指定的候选内核必须存在，避免安装验收误用普通 Electron。
  if (override) throw Error('指定的内核缺失，请检查 ELECTRON_OVERRIDE_DIST_PATH ' + binary)
  console.warn('已激活的定制内核文件缺失，改用普通 Electron 兼容模式。')
  return undefined
}

// Resolve explicitly even when pnpm has not downloaded the stock Electron package.
export function customRuntime() {
  const { electron } = JSON.parse(
    readFileSync(join(root, 're-anchor-kernel', 'kernel.json'), 'utf8'),
  )
  return selectedRuntime(
    runtimeHome,
    electron.version,
    process.platform,
    process.arch,
    process.env.ELECTRON_OVERRIDE_DIST_PATH,
  )
}

export function runtimePath() {
  const active = customRuntime()
  if (active) return active
  return createRequire(join(desktopDirectory, 'package.json'))('electron')
}
