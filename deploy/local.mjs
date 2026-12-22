// Regular runs reuse the development database. Checks own a disposable MySQL container.
import { spawnSync } from 'node:child_process'
import { runtimePath } from './lib/runtime.mjs'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  agentDirectory,
  desktopDirectory,
  kimiKeyFile,
  prepareKeyFile,
  root,
  serverJar,
} from './lib/paths.mjs'
import { startDatabase } from './lib/podman.mjs'
import { availablePort, LocalProcesses, waitForService } from './lib/processes.mjs'

const checkPackage = process.argv.includes('--check-package')
const checkBilibili = process.argv.includes('--check-bilibili')
const checkPages = process.argv.includes('--check-pages')
const isolated = checkPages || checkBilibili || checkPackage || process.argv.includes('--check')
const local = isolated ? mkdtempSync(join(tmpdir(), 'ra-verify-')) : join(root, '.local', 'app')
const processes = new LocalProcesses()
const python = join(
  agentDirectory,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
)

function startAgent(port) {
  const config =
    isolated && !checkBilibili
      ? { RA_MODEL_MODE: 'fixture', RA_MODEL_PROVIDER: 'kimi', RA_MODEL_ID: 'kimi-k3.1-pro' }
      : {
          RA_MODEL_MODE: process.env.RA_MODEL_MODE || 'auto',
          RA_MODEL_PROVIDER: 'kimi',
          RA_MODEL_KEY_FILE: kimiKeyFile,
        }
  return processes.start(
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
    config,
  )
}

function startBusiness(port, agentPort, db) {
  return processes.start('java', ['-jar', serverJar, '--spring.profiles.active=podman'], local, {
    SERVER_ADDRESS: '127.0.0.1',
    SERVER_PORT: String(port),
    SPRING_DATASOURCE_URL: db.url,
    SPRING_DATASOURCE_USERNAME: db.username,
    RA_DB_PASSWORD_FILE: db.passwordFile,
    RA_AGENT_URL: 'http://127.0.0.1:' + agentPort,
  })
}

async function runDesktop(serverPort) {
  const env = {
    RA_API_PORT: String(serverPort),
    RA_API_URL: '',
    RA_DEV: '',
    RA_DEV_USER_DATA: '',
    RA_ALLOW_TEST_DATA: isolated ? '1' : '0',
  }
  if (checkPackage) {
    return processes.run(
      process.execPath,
      [join(root, 're-anchor-testing', 'test', 'packaged.cjs')],
      desktopDirectory,
      env,
    )
  }
  const electron = runtimePath()
  if (checkBilibili) {
    const ids = process.argv.slice(process.argv.indexOf('--check-bilibili') + 1)
    return processes.run(
      electron,
      [join(root, 're-anchor-testing', 'test', 'bilibili-live.cjs'), ...ids],
      desktopDirectory,
      env,
    )
  }
  if (!isolated) return processes.run(electron, ['.'], desktopDirectory, env, true)
  if (checkPages)
    return processes.run(
      electron,
      ['.', '--ra-smoke', '--ra-ui', '--ra-pages-ui'],
      desktopDirectory,
      env,
    )
  for (const suite of ['--ra-integration', '--ra-ui']) {
    await processes.run(electron, ['.', '--ra-smoke', suite], desktopDirectory, env)
  }
}

// 端口占用不代表一定是本应用。只有 Electron 通知了已有实例，才视为唤醒成功。
function activateDesktop() {
  if (!existsSync(join(desktopDirectory, 'dist', 'system', 'tray.js'))) return false
  const electron = runtimePath()
  const probe = spawnSync(electron, ['.', '--ra-activate-only'], {
    cwd: desktopDirectory,
    windowsHide: true,
    timeout: 8000,
  })
  return probe.status === 0
}

async function main() {
  const probeOnly = process.argv.includes('--activate-only')
  let serverPort
  try {
    serverPort = await availablePort(isolated ? 0 : 18080)
  } catch (error) {
    if (!isolated && activateDesktop()) {
      console.log('已唤醒正在运行的 Re:Anchor 工作台。')
      return
    }
    throw error
  }
  if (probeOnly) {
    process.exitCode = 2
    return
  }
  mkdirSync(local, { recursive: true })
  if (!isolated || checkBilibili) prepareKeyFile()
  const agentPort = await availablePort(isolated ? 0 : 18001)
  const database = await startDatabase({ isolated })
  try {
    const ai = startAgent(agentPort)
    const business = startBusiness(serverPort, agentPort, database)
    const [state] = await Promise.all([
      waitForService(ai, agentPort),
      waitForService(business, serverPort),
    ])
    console.log('本地服务已就绪。数据目录', local)
    console.log('AI', state.provider, state.model, state.mode)
    if (state.mode === 'off') console.log('AI 未启用。请将 Kimi 开放平台密钥写入', kimiKeyFile)
    await runDesktop(serverPort)
  } finally {
    processes.stopAll()
    database.cleanup()
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => processes.stopAll())
process.on('exit', () => processes.stopAll())
await main()
