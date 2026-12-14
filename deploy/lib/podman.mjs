import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { secretDirectory } from './paths.mjs'

const image = 'docker.io/library/mysql:8.4'
const volume = 're-anchor-mysql-data'
const owner = 'io.reanchor.database'
const development = {
  name: 're-anchor-mysql',
  database: 're_anchor',
  username: 'ra_app',
  port: 13316,
}
const credentials = {
  root: { name: 're-anchor-mysql-admin', file: 'mysql-admin' },
  app: { name: 're-anchor-mysql-app', file: 'mysql-app' },
  test: { name: 're-anchor-mysql-test', file: 'mysql-test' },
}

function podman(args, { input, allowMissing = false } = {}) {
  const result = spawnSync('podman', args, {
    encoding: 'utf8',
    windowsHide: true,
    input,
    timeout: 180000,
  })
  if (result.error)
    throw Error('无法运行 Podman，请检查安装和虚拟机状态。', { cause: result.error })
  if (allowMissing && result.status === 1) return null
  if (result.status !== 0) throw Error('Podman ' + args[0] + ' 失败。' + result.stderr.trim())
  return result.stdout.trim()
}

function ensureMachine() {
  if (process.platform === 'win32') {
    const status = podman(['machine', 'inspect', '--format', '{{.State}}'])
    if (status === 'stopped') podman(['machine', 'start'])
  }
  podman(['info', '--format', 'json'])
}

function ensureSecret(secret, existingData) {
  const file = join(secretDirectory, secret.file)
  const registered = podman(['secret', 'exists', secret.name], { allowMissing: true }) !== null
  if (!existsSync(file)) {
    if (registered || existingData) throw Error('缺少原数据库凭据，需先恢复 ' + file)
    writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
  }
  const value = readFileSync(file, 'utf8').trim()
  if (!value) throw Error('数据库凭据不能为空 ' + file)
  if (!registered) podman(['secret', 'create', secret.name, '-'], { input: value })
  return file
}

function containerExists(name) {
  return podman(['container', 'exists', name], { allowMissing: true }) !== null
}

function verifyOwnership(name) {
  const label = podman([
    'container',
    'inspect',
    '--format',
    '{{index .Config.Labels "io.reanchor.database"}}',
    name,
  ])
  if (label !== name) throw Error('同名容器不属于本项目，已停止操作 ' + name)
}

function createDatabase(config, appSecret, isolated) {
  const { name, database, username, port } = config
  const storage = isolated
    ? ['--rm', '--tmpfs', '/var/lib/mysql:rw,size=512m']
    : ['--volume', volume + ':/var/lib/mysql']
  podman([
    'run',
    '--detach',
    '--name',
    name,
    '--label',
    owner + '=' + name,
    ...storage,
    '--publish',
    '127.0.0.1:' + port + ':3306',
    '--secret',
    credentials.root.name,
    '--secret',
    appSecret.name,
    '--env',
    'MYSQL_ROOT_PASSWORD_FILE=/run/secrets/' + credentials.root.name,
    '--env',
    'MYSQL_PASSWORD_FILE=/run/secrets/' + appSecret.name,
    '--env',
    'MYSQL_ROOT_HOST=localhost',
    '--env',
    'MYSQL_DATABASE=' + database,
    '--env',
    'MYSQL_USER=' + username,
    '--health-cmd',
    'mysqladmin --protocol=tcp --host=127.0.0.1 --silent ping',
    '--health-interval',
    '10s',
    '--health-retries',
    '6',
    '--health-start-period',
    '40s',
    image,
    '--character-set-server=utf8mb4',
    '--collation-server=utf8mb4_0900_ai_ci',
    '--default-time-zone=+00:00',
    '--innodb-buffer-pool-size=64M',
  ])
}

async function waitForLogin(config, secret) {
  const { name, username, database } = config
  const probe =
    'export MYSQL_PWD="$(cat /run/secrets/' +
    secret.name +
    ')" && exec mysql --protocol=tcp -h127.0.0.1 -u' +
    username +
    ' -D' +
    database +
    ' -Nse "SELECT 1"'
  for (let attempt = 0; attempt < 75; attempt++) {
    const result = podman(['exec', name, 'sh', '-ec', probe], { allowMissing: true })
    if (result === '1') return
    await delay(800)
  }
  throw Error('MySQL 账户未就绪，请检查 podman logs ' + name)
}

export async function startDatabase({ isolated = false } = {}) {
  ensureMachine()
  mkdirSync(secretDirectory, { recursive: true, mode: 0o700 })
  const config = isolated
    ? {
        name: 're-anchor-check-' + randomUUID().slice(0, 8),
        database: 're_anchor_test',
        username: 'ra_test',
        port: '',
      }
    : development
  const { name, username, database } = config
  const present = containerExists(name)
  if (present) verifyOwnership(name)
  const hasData =
    present || (!isolated && podman(['volume', 'exists', volume], { allowMissing: true }) !== null)
  const appSecret = isolated ? credentials.test : credentials.app
  ensureSecret(credentials.root, hasData)
  const passwordFile = ensureSecret(appSecret, hasData)
  if (!present) createDatabase(config, appSecret, isolated)
  else if (podman(['inspect', '--format', '{{.State.Running}}', name]) !== 'true')
    podman(['start', name])

  const cleanup = () => {
    if (isolated && containerExists(name)) stopDatabase(name)
  }
  try {
    const binding = podman(['port', name, '3306/tcp'])
    const match = /^127\.0\.0\.1:(\d+)$/.exec(binding)
    if (!match || (!isolated && Number(match[1]) !== config.port))
      throw Error('MySQL 端口映射与预期不符 ' + binding)
    await waitForLogin(config, appSecret)
    const url =
      'jdbc:mysql://' +
      binding +
      '/' +
      database +
      '?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&sslMode=PREFERRED&allowPublicKeyRetrieval=true'
    console.log('Podman MySQL 已就绪', binding, database)
    return { url, username, passwordFile, cleanup }
  } catch (error) {
    cleanup()
    throw error
  }
}

export function stopDatabase(name = development.name) {
  verifyOwnership(name)
  podman(['stop', '--time', '20', name])
}
