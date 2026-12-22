import {
  existsSync,
  readFileSync,
  mkdirSync,
  openSync,
  closeSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { checkHost, environment, lock, options, project } from './config.mjs'
import { sync, restore } from './source.mjs'
import { compile, install } from './build.mjs'

function main() {
  const action = process.argv[2] || 'build'
  if (
    !['doctor', 'sync', 'restore', 'compile', 'install', 'build'].includes(action) ||
    process.argv.length > 3
  )
    throw Error(
      '用法 node re-anchor-kernel/scripts/cli.mjs [doctor|sync|restore|compile|install|build]',
    )
  const c = options()
  // Preserve the Windows project's existing Node 22 installations without changing global PATH.
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (c.win && (major < 22 || (major === 22 && minor < 18)) && !process.env.RA_KERNEL_REEXEC) {
    const node = [
      join(c.root, 'node_modules', 'node-win-x64', 'bin', 'node.exe'),
      join(process.env.APPDATA || '', 'nvm', 'v22.20.0', 'node.exe'),
    ].find(existsSync)
    if (node) {
      const r = spawnSync(node, process.argv.slice(1), {
        stdio: 'inherit',
        env: {
          ...process.env,
          PATH: join(node, '..') + ';' + process.env.PATH,
          RA_KERNEL_REEXEC: '1',
        },
      })
      process.exitCode = r.status ?? 1
      return
    }
  }
  const manifest = JSON.parse(
    readFileSync(join(project, 're-anchor-desktop', 'package.json'), 'utf8'),
  )
  if (manifest.devDependencies.electron !== lock.electron.version)
    throw Error('Electron 依赖与 kernel.json 不一致')
  console.log(
    '[kernel]',
    action,
    c.platform,
    c.arch,
    'Node',
    process.version,
    'Electron',
    lock.electron.version,
    'Chromium',
    lock.chromium.version,
    c.root,
  )
  const env = environment(c)
  checkHost(c, env, action === 'install')
  if (action === 'doctor') return
  mkdirSync(c.root, { recursive: true })
  const mutex = join(c.root, '.re-anchor-building')
  let fd
  try {
    fd = openSync(mutex, 'wx')
  } catch (e) {
    if (e.code === 'EEXIST') throw Error('已有构建任务。若已异常退出，请核对 PID 后删除 ' + mutex)
    throw e
  }
  try {
    writeFileSync(fd, String(process.pid))
    if (['build', 'sync', 'restore'].includes(action)) sync(c, env)
    if (action === 'restore') restore(c.electron, env)
    if (['compile', 'build'].includes(action)) compile(c, env)
    if (['install', 'build'].includes(action)) install(c)
  } finally {
    closeSync(fd)
    unlinkSync(mutex)
  }
}

try {
  main()
} catch (error) {
  console.error('[kernel]', error.message)
  process.exitCode = 1
}
