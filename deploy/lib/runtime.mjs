import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { desktopDirectory, root } from './paths.mjs'

// Only the build that passed the native smoke test becomes the default.
// Standard Electron remains usable for element-only policies.
export function runtimePath() {
  const active = join(root, '.local', 'kernel', 'active.txt')
  if (
    process.platform === 'win32' &&
    !process.env.ELECTRON_OVERRIDE_DIST_PATH &&
    existsSync(active)
  ) {
    const id = readFileSync(active, 'utf8').trim()
    if (!/^45[.]7[.]0-[0-9a-f]{32}$/.test(id)) throw Error('定制内核版本记录无效')
    const binary = join(root, '.local', 'kernel', id, 'electron.exe')
    if (!existsSync(binary)) throw Error('本地定制内核缺失，请重新安装')
    return binary
  }
  return createRequire(join(desktopDirectory, 'package.json'))('electron')
}
