import { spawnSync } from 'node:child_process'
import { runtimePath } from './lib/runtime.mjs'
import { desktopDirectory } from './lib/paths.mjs'

const result = spawnSync(runtimePath(), ['.', ...process.argv.slice(2)], {
  cwd: desktopDirectory,
  stdio: 'inherit',
  windowsHide: true,
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
