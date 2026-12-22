import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { executable, runtimeHome } from '../../deploy/lib/runtime.mjs'
import { kernel, lock, project, run } from './config.mjs'
import { checkSource, restore } from './source.mjs'

export function argsFor(c) {
  const settings = readFileSync(join(kernel, 'args.gn'), 'utf8').trim().split(/\r?\n/)
  settings.splice(
    1,
    0,
    'override_electron_version = "' + lock.electron.version + '"',
    'target_cpu = "' + c.arch + '"',
  )
  return settings.join('\n') + '\n'
}

export function compile(c, env) {
  checkSource(c, env)
  restore(c.electron, env)
  mkdirSync(c.out, { recursive: true })
  const file = join(c.out, 'args.gn')
  const args = argsFor(c)
  if (!existsSync(file) || readFileSync(file, 'utf8') !== args) writeFileSync(file, args)
  run(c.gn, ['gen', 'out/ReAnchor', '--fail-on-unused-args'], c.src, env)
  run(
    c.ninja,
    ['-C', 'out/ReAnchor', '-j', String(c.jobs), 'electron:electron_dist_zip'],
    c.src,
    env,
  )
  if (!existsSync(c.zip)) throw Error('找不到内核产物 ' + c.zip)
}

// Use the package manager that started this script, or the project's pinned pnpm via npm.
export function pnpm(args, env) {
  const cli = process.env.npm_execpath
  if (cli && /[/\\]pnpm\.[cm]?js$/i.test(cli))
    return run(process.execPath, [cli, ...args], project, env)
  const manager = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).packageManager
  run(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['exec', '--yes', '--package=' + manager, '--', 'pnpm', ...args],
    project,
    env,
  )
}

export function unpack(c, dir, env) {
  if (c.win) run('tar.exe', ['-xf', c.zip, '-C', dir], project, env)
  else run('/usr/bin/ditto', ['-x', '-k', c.zip, dir], project, env)
}

export function activate(c, home, extract, verify) {
  const id = [lock.electron.version, c.platform, c.arch, randomUUID().replaceAll('-', '')].join('-')
  const dir = join(home, id)
  mkdirSync(dir, { recursive: true })
  extract(dir)
  const binary = executable(dir, c.platform)
  if (
    !existsSync(binary) ||
    readFileSync(join(dir, 'version'), 'utf8').trim().replace(/^v/, '') !== lock.electron.version
  )
    throw Error('内核可执行文件或版本不符 ' + binary)
  verify(dir)
  const temp = join(home, id + '.tmp')
  writeFileSync(temp, id + '\n', { flag: 'wx' })
  renameSync(temp, join(home, 'active.txt'))
  console.log('[kernel] 已通过验收并激活', binary)
}

export function install(c) {
  if (!existsSync(c.zip)) throw Error('找不到 ' + c.zip + '，请先执行 pnpm kernel:build')
  const env = { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' }
  delete env.ELECTRON_OVERRIDE_DIST_PATH
  delete env.ELECTRON_RUN_AS_NODE
  pnpm(['install', '--frozen-lockfile'], env)
  pnpm(['run', 'build'], env)
  activate(
    c,
    runtimeHome,
    (dir) => unpack(c, dir, env),
    (dir) => {
      const trial = {
        ...env,
        ELECTRON_OVERRIDE_DIST_PATH: dir,
        RA_EXPECT_CHROMIUM: lock.chromium.version,
        RA_EXPECT_ARCH: c.arch,
      }
      pnpm(['run', 'check:kernel'], trial)
      pnpm(['run', 'smoke'], trial)
    },
  )
}
