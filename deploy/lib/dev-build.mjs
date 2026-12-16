import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, delimiter } from 'node:path'
import { agentDirectory, desktopDirectory, root } from './paths.mjs'

export const projects = ['matcher', 'testing', 'extension', 'desktop']
const workspace = [...projects, 'web']
export const project = (name) => join(root, 're-anchor-' + name)
export const devDirectory = join(root, '.local', 'dev')
const windows = process.platform === 'win32'
export const python = join(agentDirectory, '.venv', windows ? 'Scripts/python.exe' : 'bin/python')
const serverOutput = join(project('server'), 'target/dev')
const dependencies = join(serverOutput, 'deps.txt')

function hash(data) {
  return createHash('sha256').update(data).digest('hex')
}
function read(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}
export function fingerprint(paths) {
  return hash(JSON.stringify(paths.sort().map((path) => [path, hash(readFileSync(path))])))
}
function files(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => join(item.parentPath, item.name))
}

const marker = (name) => join(devDirectory, name + '.stamp')
async function ensure(name, key, outputs, task, force = false) {
  if (!force && read(marker(name)) === key && outputs.every(existsSync)) return false
  console.log('[dev] 正在更新 ' + name)
  const start = Date.now()
  mkdirSync(devDirectory, { recursive: true })
  // A failed compiler may have written partial output, even if the developer undoes the edit.
  writeFileSync(marker(name), '')
  await task()
  if (!outputs.every(existsSync)) throw Error(name + ' 构建产物不完整')
  writeFileSync(marker(name), key)
  console.log('[dev] ' + name + ' 就绪，耗时 ' + (Date.now() - start) + ' ms')
  return true
}

// Only literal arguments are passed through cmd.exe for Windows .cmd wrappers.
function tool(processes, command, ...args) {
  return windows
    ? processes.run('cmd.exe', ['/d', '/c', command, ...args], root)
    : processes.run(command, args, root)
}

export async function setup(processes, force = false) {
  const manifests = workspace.map((name) => join(project(name), 'package.json'))
  const js = fingerprint([
    ...manifests,
    ...['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'].map((p) => join(root, p)),
  ])
  const modules = workspace.map((name) => join(project(name), 'node_modules/typescript/bin/tsc'))
  await ensure(
    'pnpm',
    js,
    modules,
    () => tool(processes, 'pnpm', 'install', '--frozen-lockfile'),
    force,
  )
  const electron = join(desktopDirectory, 'node_modules/electron')
  const binary = read(join(electron, 'path.txt')).trim()
  if (force || !binary || !existsSync(join(electron, 'dist', binary)))
    await tool(processes, 'pnpm', '--filter', '@re-anchor/desktop', 'exec', 'install-electron')

  const py = fingerprint(['pyproject.toml', 'uv.lock'].map((name) => join(agentDirectory, name)))
  await ensure(
    'python',
    py,
    [python],
    () => processes.run('uv', ['sync', '--project', 're-anchor-agent', '--frozen'], root),
    force,
  )
}

// Both esbuild bundles inline the SDK. Their stamps must include its inputs.
export function buildKeys(inputs) {
  return {
    ...inputs,
    extension: hash(inputs.extension + inputs.matcher),
    testing: hash(inputs.testing + inputs.matcher),
  }
}

export async function buildDesktop(processes) {
  const contracts = fingerprint(
    ['policy.d.ts', 'relay.d.ts'].map((p) => join(root, 'contracts', p)),
  )
  const bundles = {
    extension: ['relay.js', 'worker.js', 'content.js', 'manifest.json', 'relay.html'],
    testing: ['index.cjs', 'runner.js', 'fixture.js'],
  }
  const keys = {}
  const outputs = {}
  for (const name of projects) {
    const dir = project(name)
    const src = files(join(dir, 'src'))
    const config = bundles[name] ? 'build.mjs' : 'tsconfig.json'
    keys[name] =
      fingerprint([...src, join(dir, config)]) +
      read(marker('pnpm')) +
      (name === 'matcher' ? '' : contracts)
    const targetFiles =
      bundles[name] ??
      src
        .filter((p) => p.endsWith('.ts') && !p.endsWith('.d.ts'))
        .map((p) => p.slice(join(dir, 'src').length + 1).replace(/\.ts$/, '.js'))
    outputs[name] = targetFiles.map((p) => join(dir, 'dist', p))
  }
  outputs.matcher.push(join(project('matcher'), 'dist/index.d.ts'))
  const stamps = buildKeys(keys)
  function build(name) {
    return ensure(name, stamps[name], outputs[name], () =>
      processes.run(
        process.execPath,
        [bundles[name] ? 'build.mjs' : 'node_modules/typescript/bin/tsc'],
        project(name),
      ),
    )
  }
  const changed = await build('matcher')
  const rest = await Promise.allSettled(['extension', 'testing', 'desktop'].map(build))
  const failure = rest.find((result) => result.status === 'rejected')
  if (failure) throw failure.reason
  return changed || rest.some((result) => result.value)
}

export async function buildServer(processes) {
  const dir = project('server')
  const sources = files(join(dir, 'src/main'))
  const pom = join(dir, 'pom.xml')
  const classFile = join(serverOutput, 'classes/io/reanchor/server/ServerApplication.class')
  // Delete stale classes/resources on a rename or removal. Normal edits use Maven's incremental compile.
  const structure = hash(JSON.stringify(sources.sort()) + read(pom))
  const reset = structure !== read(marker('server-files')) || !existsSync(dependencies)
  return ensure(
    'server',
    fingerprint([...sources, pom]),
    [classFile, dependencies],
    async () => {
      await tool(
        processes,
        'mvn',
        '-B',
        '-q',
        '-ntp',
        '-Pdev',
        '-f',
        're-anchor-server/pom.xml',
        ...(reset
          ? [
              'clean',
              'compile',
              'dependency:build-classpath',
              '-DincludeScope=runtime',
              '-Dmdep.outputFile=target/dev/deps.txt',
            ]
          : ['compile']),
      )
      writeFileSync(marker('server-files'), structure)
    },
    reset,
  )
}

export function serverArgs() {
  return [
    '-cp',
    join(serverOutput, 'classes') + delimiter + readFileSync(dependencies, 'utf8').trim(),
    'io.reanchor.server.ServerApplication',
    '--spring.profiles.active=podman',
  ]
}
