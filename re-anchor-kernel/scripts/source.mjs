import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  copyFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { kernel, lock, run } from './config.mjs'

const text = (f) => readFileSync(f, 'utf8')
const head = (dir, env) => run('git', ['rev-parse', 'HEAD'], dir, env, true)
const chromium = lock.chromium
const electron = lock.electron
const patch = join(kernel, 'electron-' + electron.version + '.patch')

export function download(
  task,
  wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return task()
    } catch (error) {
      if (attempt >= 3 || error.code === 'ENOENT') throw error
      console.warn('[kernel] 下载失败，稍后重试', attempt + '/2', error.message)
      wait(attempt * 3000)
    }
  }
}

function checkout(dir, repo, env, tag) {
  mkdirSync(dir, { recursive: true })
  if (!existsSync(join(dir, '.git'))) {
    if (readdirSync(dir).length) throw Error('下载目录非空，请使用新的 RA_KERNEL_ROOT ' + dir)
    run('git', ['init', '--quiet'], dir, env)
    run('git', ['remote', 'add', 'origin', repo.url], dir, env)
  }
  if (!existsSync(join(dir, '.git', 'index'))) {
    download(() =>
      run(
        'git',
        [
          'fetch',
          '--no-tags',
          '--depth=1',
          repo.url,
          tag ? 'refs/tags/' + tag + ':refs/tags/' + tag : repo.revision,
        ],
        dir,
        env,
      ),
    )
    if (run('git', ['rev-parse', 'FETCH_HEAD^{commit}'], dir, env, true) !== repo.revision)
      throw Error('上游提交不符合版本锁定 ' + dir)
    run('git', ['checkout', '--detach', repo.revision], dir, env)
  }
  if (head(dir, env) !== repo.revision)
    throw Error('源码版本冲突，请使用另一个 RA_KERNEL_ROOT 目录 ' + dir)
}

export function checkSource(c, env) {
  if (
    head(c.electron, env) !== electron.revision ||
    head(c.depot, env) !== lock.depotTools.revision
  )
    throw Error('Electron 或 depot_tools 版本不符，请使用新的 RA_KERNEL_ROOT')
  // Electron applies its own upstream patches as commits over this Chromium base.
  run('git', ['merge-base', '--is-ancestor', chromium.revision, 'HEAD'], c.src, env, true)
  const commits = JSON.parse(text(join(c.work, '.gclient_previous_sync_commits')))
  if (commits.src !== chromium.revision || commits['src/electron'] !== electron.revision)
    throw Error('gclient 同步版本不符合 kernel.json')
  const version = text(join(c.src, 'chrome', 'VERSION'))
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split('=')[1])
    .join('.')
  if (version !== chromium.version || !existsSync(c.gn) || !existsSync(c.ninja))
    throw Error('Chromium 版本不符或编译依赖不完整')
}

export function sync(c, env) {
  mkdirSync(c.work, { recursive: true })
  checkout(c.depot, lock.depotTools, env)
  const ready = join(c.work, '.re-anchor-synced.json')
  if (existsSync(ready) || existsSync(join(c.out, 'dist.zip'))) {
    checkSource(c, env)
    if (existsSync(ready) && JSON.parse(text(ready)).head !== head(c.src, env))
      throw Error('缓存中的 Chromium HEAD 已变化，请使用新的 RA_KERNEL_ROOT')
    console.log('[kernel] 已校验本地锁定源码，复用编译缓存')
    return
  }
  const config = join(c.work, '.gclient')
  const solution =
    'solutions = [{"name":"src/electron","url":"' +
    electron.url +
    '","managed":False,"custom_vars":{"checkout_configuration":"small","checkout_clang_tidy":False}}]\n'
  if (existsSync(config) && text(config) !== solution)
    throw Error('此目录已有其他 .gclient 配置，请使用新的 RA_KERNEL_ROOT')
  writeFileSync(config, solution)
  download(() =>
    run(c.win ? 'bootstrap\\win_tools.bat' : join(c.depot, 'ensure_bootstrap'), [], c.depot, env),
  )
  // Fetch the exact revision before creating src/electron in the nested worktree.
  if (!existsSync(join(c.src, '.git', 'index'))) checkout(c.src, chromium, env)
  else run('git', ['merge-base', '--is-ancestor', chromium.revision, 'HEAD'], c.src, env, true)
  checkout(c.electron, electron, env, 'v' + electron.version)
  download(() =>
    run(
      c.win ? 'gclient.bat' : join(c.depot, 'gclient'),
      [
        'sync',
        '--no-history',
        '-j',
        String(Math.min(12, c.jobs)),
        '-r',
        'src@' + chromium.revision,
      ],
      c.work,
      env,
    ),
  )
  checkSource(c, env)
  writeFileSync(ready, JSON.stringify({ head: head(c.src, env) }))
}

export function restore(dir, env) {
  if (head(dir, env) !== electron.revision) throw Error('不能向其他版本的 Electron 应用补丁')
  const check = ['apply', '--reverse', '--check', patch]
  try {
    run('git', check, dir, env, true)
  } catch {
    run('git', ['apply', '--check', patch], dir, env)
    run('git', ['apply', patch], dir, env)
    run('git', check, dir, env, true)
  }
  for (const name of ['page_access_rules.h', 'page_access_rules.cc']) {
    const from = join(kernel, name)
    const to = join(dir, 'shell', 'browser', name)
    if (!existsSync(to) || !readFileSync(from).equals(readFileSync(to))) copyFileSync(from, to)
  }
  console.log('[kernel] 已还原 Re:Anchor C++ 导航拦截和 WebContents 接口')
}
