import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, watch } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import {
  agentDirectory,
  desktopDirectory,
  kimiKeyFile,
  prepareKeyFile,
  root,
} from './lib/paths.mjs'
import { availablePort, LocalProcesses, waitForService } from './lib/processes.mjs'
import { startDatabase } from './lib/podman.mjs'
import {
  buildDesktop,
  buildServer,
  project,
  projects,
  python,
  serverArgs,
  setup,
} from './lib/dev-build.mjs'
import { controlPath, listen, request } from './lib/dev-control.mjs'

const isolated = process.env.RA_DEV_ISOLATED === '1'
const pipe = controlPath(isolated)
const command = process.argv.slice(2).join(' ') || 'start'
const processes = new LocalProcesses(true)
const watchers = []
const children = new Map()
const started = Date.now()
let phase = '启动中'
let serverPort, agentPort, db, local, vite, control
let pending = Promise.resolve()
let stopping = false

function serial(fn) {
  const current = pending.then(() => {
    if (stopping) throw Error('正在停止开发环境')
    return fn()
  })
  pending = current.catch(() => {})
  return current
}

function stop() {
  if (stopping) return
  stopping = true
  for (const close of watchers) close()
  control?.close()
  processes.stopAll()
  void vite?.close()
  db?.cleanup()
}

function spawn(name, cmd, args, cwd, env) {
  const child = processes.start(cmd, args, cwd, env, name === 'desktop')
  children.set(name, child)
  child.once('close', (code) => {
    if (stopping || children.get(name) !== child) return
    children.delete(name)
    if (name === 'desktop' && code === 42) {
      void serial(() => desktop()).catch(report)
    } else {
      console.log('[dev] ' + name + ' 已退出，执行 pnpm dev:restart ' + name + ' 可重新启动。')
    }
  })
  return child
}

async function startService(name) {
  const current = children.get(name)
  if (current) {
    children.delete(name)
    const closed = once(current, 'close')
    processes.stop(current)
    await closed
  }
  const port = await availablePort(name === 'agent' ? agentPort : serverPort)
  const child =
    name === 'agent'
      ? spawn(
          name,
          python,
          [
            '-m',
            'uvicorn',
            'app.main:app',
            '--host',
            '127.0.0.1',
            '--port',
            String(port),
            '--no-access-log',
          ],
          agentDirectory,
          {
            RA_MODEL_MODE: isolated ? 'fixture' : process.env.RA_MODEL_MODE || 'auto',
            RA_MODEL_PROVIDER: 'kimi',
            RA_MODEL_KEY_FILE: isolated ? '' : kimiKeyFile,
          },
        )
      : spawn(name, 'java', serverArgs(), local, {
          SERVER_ADDRESS: '127.0.0.1',
          SERVER_PORT: String(port),
          SPRING_DATASOURCE_URL: db.url,
          SPRING_DATASOURCE_USERNAME: db.username,
          RA_DB_PASSWORD_FILE: db.passwordFile,
          RA_AGENT_URL: 'http://127.0.0.1:' + agentPort,
        })
  const state = await waitForService(child, port)
  console.log('[dev] ' + name + ' 就绪，端口 ' + port, state.mode ?? '')
}

async function desktop(restart = false) {
  await buildDesktop(processes)
  const exe = createRequire(join(desktopDirectory, 'package.json'))('electron')
  const env = {
    RA_DEV: '1',
    RA_DEV_USER_DATA: isolated ? local : '',
    RA_ALLOW_TEST_DATA: isolated ? '1' : '0',
    RA_API_URL: '',
    RA_API_PORT: String(serverPort),
  }
  if (children.has('desktop')) {
    // The existing instance shows a confirmation before losing temporary work.
    await processes.run(
      exe,
      ['.', restart ? '--ra-dev-restart' : '--ra-activate-only'],
      desktopDirectory,
      env,
    )
    return restart ? '请在客户端确认重启。' : '已唤醒客户端。'
  }
  const args = isolated ? ['.', '--start-minimized'] : ['.']
  await once(spawn('desktop', exe, args, desktopDirectory, env), 'spawn')
  return '已启动客户端。'
}

function status() {
  const lines = ['开发环境' + (isolated ? '（隔离）' : '') + ' ' + phase]
  for (const [name, port] of [['server', serverPort], ['agent', agentPort], ['desktop']]) {
    const child = children.get(name)
    lines.push(name + (port ? ' :' + port : '') + (child ? ' PID ' + child.pid : ' 未运行'))
  }
  if (vite) lines.push('web :5173')
  return lines.join('\n')
}

function dispatch(message) {
  if (message === 'status') return status()
  if (message === 'stop') {
    stop()
    return '已停止本次开发进程。'
  }
  if (message === 'setup') throw Error('请先执行 pnpm dev:stop 再重新安装依赖。')
  return serial(async () => {
    if (message === 'start' || message === 'restart desktop') return desktop(message !== 'start')
    if (message !== 'restart agent' && message !== 'restart server') throw Error('不支持的开发命令')
    const name = message.slice('restart '.length)
    if (name === 'server') await buildServer(processes)
    await startService(name)
    return name + ' 已重新启动。'
  })
}

function report(error) {
  console.error('[dev]', error.message)
}

function watchBuild(directories, configs, rebuild, accept = () => true) {
  let timer
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => void serial(rebuild).catch(report), 350)
  }
  const handles = directories.map((dir) =>
    watch(dir, { recursive: true }, (_, file) => {
      if (!file || accept(file)) schedule()
    }),
  )
  for (const [name, names] of Object.entries(configs)) {
    handles.push(
      watch(project(name), (_, file) => {
        if (names.includes(file)) schedule()
      }),
    )
  }
  watchers.push(() => {
    clearTimeout(timer)
    for (const handle of handles) handle.close()
  })
}

async function start() {
  local = isolated ? mkdtempSync(join(tmpdir(), 'ra-dev-')) : join(root, '.local/app')
  mkdirSync(local, { recursive: true })
  serverPort = await availablePort(isolated ? 0 : 18080)
  agentPort = await availablePort(isolated ? 0 : 18001)
  await availablePort(5173)
  await setup(processes)
  const { startWorkbench } = await import('../re-anchor-web/dev.mjs')
  vite = await startWorkbench()
  if (stopping) return vite.close()
  watchBuild(
    [...projects.map((name) => join(project(name), 'src')), join(root, 'contracts')],
    Object.fromEntries(projects.map((name) => [name, ['build.mjs', 'tsconfig.json']])),
    async () => {
      if (await buildDesktop(processes))
        console.log('[dev] 桌面相关模块已更新。在客户端按 Ctrl+Shift+R 确认重启，后端保持运行。')
    },
  )
  watchBuild([join(project('server'), 'src/main')], { server: ['pom.xml'] }, async () => {
    if (await buildServer(processes)) await startService('server')
  })
  // Uvicorn's Windows reloader sends CTRL_C_EVENT to a shared console. Let the
  // supervisor replace only its own Agent process and ignore bytecode writes.
  watchBuild(
    [join(agentDirectory, 'app')],
    {},
    () => startService('agent'),
    (file) => file.endsWith('.py'),
  )
  if (!isolated) prepareKeyFile()
  await Promise.all([buildDesktop(processes), buildServer(processes)])
  if (stopping) return
  db = await startDatabase({ isolated })
  if (stopping) return db.cleanup()
  await Promise.all([startService('agent'), startService('server')])
  await desktop()
  phase = '已就绪'
  console.log(status())
  console.log(
    '[dev] 启动至发起客户端进程共 ' +
      (Date.now() - started) +
      ' ms。退出客户端不停止服务，按 Ctrl+C 或 pnpm dev:stop 结束开发。',
  )
}

async function main() {
  if (!/^(start|status|stop|setup|restart (desktop|server|agent))$/.test(command))
    throw Error('可执行 pnpm dev:restart desktop、server 或 agent。')
  const response = await request(pipe, command)
  if (response !== undefined) return console.log(response)
  if (command === 'status' || command === 'stop') return console.log('没有运行中的开发环境。')
  if (command !== 'start' && command !== 'setup') throw Error('请先执行 pnpm dev。')
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop)
  process.once('exit', stop)
  if (command === 'setup') return setup(processes, true)
  control = await listen(pipe, dispatch)
  await serial(start)
}

// Match start.ps1 on machines whose default NVM version is older than this project.
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 12)) {
  const dir = join(process.env.APPDATA || '', 'nvm/v22.20.0')
  const node = join(dir, 'node.exe')
  if (process.platform !== 'win32' || !existsSync(node))
    throw Error('需要 Node.js 22.12 或更高版本')
  process.exitCode =
    spawnSync(node, process.argv.slice(1), {
      stdio: 'inherit',
      env: { ...process.env, PATH: dir + delimiter + process.env.PATH },
    }).status ?? 1
} else {
  try {
    await main()
  } catch (error) {
    if (!stopping) {
      report(error)
      stop()
      process.exitCode = 1
    }
  }
}
