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
  if (!existsSync(binary)) throw Error('本地定制内核缺失，请重新安装 ' + binary)
  return binary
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
