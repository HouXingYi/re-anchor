import { existsSync, readFileSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableParallelism, homedir } from 'node:os'
import { spawnSync } from 'node:child_process'

export const kernel = fileURLToPath(new URL('../', import.meta.url))
export const project = resolve(kernel, '..')
export const lock = JSON.parse(readFileSync(join(kernel, 'kernel.json'), 'utf8'))

export function layout(root, platform = process.platform, arch = process.arch) {
  const win = platform === 'win32'
  if (!(win && arch === 'x64') && !(platform === 'darwin' && ['x64', 'arm64'].includes(arch)))
    throw Error('仅支持 Windows x64、macOS arm64 和 macOS x64')
  if (/\s/.test(root)) throw Error('Chromium 编译目录不能包含空格，请设置 RA_KERNEL_ROOT 为短路径')
  const work = join(root, 'build')
  const src = join(work, 'src')
  const out = join(src, 'out', 'ReAnchor')
  return {
    root,
    platform,
    arch,
    win,
    work,
    src,
    out,
    zip: join(out, 'dist.zip'),
    depot: join(root, 'depot_tools'),
    electron: join(src, 'electron'),
    gn: join(src, 'buildtools', win ? 'win' : 'mac', win ? 'gn.exe' : 'gn'),
    ninja: join(src, 'third_party', 'ninja', win ? 'ninja.exe' : 'ninja'),
  }
}

export function options() {
  const base =
    process.platform === 'win32'
      ? 'C:\\data\\ra-kernel'
      : join(homedir(), '.cache', 're-anchor', process.arch)
  const paths = layout(resolve(process.env.RA_KERNEL_ROOT || base))
  const jobs = Number(
    process.env.RA_KERNEL_JOBS || Math.max(1, Math.min(14, availableParallelism() - 2)),
  )
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 64)
    throw Error('RA_KERNEL_JOBS 必须是 1 到 64 的整数')
  return { ...paths, jobs }
}

// Keep the build toolchain isolated from user Git and shell settings.
export function environment(c) {
  const env = {
    ...process.env,
    DEPOT_TOOLS_UPDATE: '0',
    DEPOT_TOOLS_WIN_TOOLCHAIN: '0',
    GIT_TERMINAL_PROMPT: '0',
    PYTHONUTF8: '1',
    ELECTRON_OUT_DIR: 'ReAnchor',
    YARN_NPM_REGISTRY_SERVER: process.env.YARN_NPM_REGISTRY_SERVER || 'https://registry.npmjs.org',
  }
  const config = {
    'core.autocrlf': 'false',
    'core.longpaths': 'true',
    'core.preloadIndex': 'true',
    'http.version': 'HTTP/1.1',
    'user.name': 'ReAnchor Builder',
    'user.email': 'build@re-anchor.invalid',
    'depot-tools.allowGlobalGitConfig': 'false',
  }
  let count = Number(env.GIT_CONFIG_COUNT || 0)
  for (const [k, v] of Object.entries(config)) {
    env['GIT_CONFIG_KEY_' + count] = k
    env['GIT_CONFIG_VALUE_' + count++] = v
  }
  env.GIT_CONFIG_COUNT = String(count)
  if (c.win)
    Object.assign(env, {
      OS: 'Windows_NT',
      PROCESSOR_ARCHITECTURE: 'AMD64',
      NUMBER_OF_PROCESSORS: String(availableParallelism()),
    })
  const path = process.env.PATH
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key]
  env.PATH = [c.depot, dirname(process.execPath), path].join(delimiter)
  return env
}

export function run(file, args, cwd, env, quiet = false) {
  if (!quiet) console.log('[kernel]', file, ...args)
  const batch = process.platform === 'win32' && /\.(bat|cmd)$/i.test(file)
  // Only fixed tool names, pinned revisions and validated integer arguments go through cmd.
  if (batch && [file, ...args].some((s) => !/^[\w@./:\\=-]+$/.test(s)))
    throw Error('无效的批处理参数')
  const result = spawnSync(batch ? 'cmd.exe' : file, batch ? ['/d', '/c', file, ...args] : args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: quiet ? 'pipe' : 'inherit',
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0)
    throw Error(
      file +
        ' ' +
        args[0] +
        ' 失败 (' +
        (result.signal ?? result.status) +
        ') ' +
        (result.stderr ?? '').trim(),
    )
  return result.stdout?.trim()
}

export function checkHost(c, env, installOnly = false) {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 18)) throw Error('构建需要 Node.js 22.18 或更新版本')
  if (installOnly) return
  run('git', ['--version'], project, env)
  if (c.win) {
    const pf = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const where = join(pf, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
    const vs =
      existsSync(where) &&
      run(
        where,
        [
          '-products',
          '*',
          '-latest',
          '-version',
          '[18.0,19.0)',
          '-requires',
          'Microsoft.VisualStudio.Component.VC.ATLMFC',
          'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
          '-property',
          'installationPath',
        ],
        project,
        env,
        true,
      )
    if (!vs)
      throw Error('请安装 VS 2026 的 C++ x64 工具和 ATL/MFC，参见 re-anchor-kernel/README.md')
    env.vs2026_install = vs
    const sdk = env.WINDOWSSDKDIR || join(pf, 'Windows Kits', '10')
    if (
      !existsSync(join(sdk, 'Include', '10.0.28000.0', 'um', 'Windows.h')) ||
      !existsSync(join(sdk, 'Debuggers', 'x64', 'symstore.exe'))
    )
      throw Error('缺少 Windows SDK 28000 或 Debugging Tools for Windows')
  } else {
    run('xcodebuild', ['-version'], project, env)
    const sdk = run('xcrun', ['--sdk', 'macosx', '--show-sdk-version'], project, env, true)
    if (!(Number.parseInt(sdk, 10) >= 15))
      throw Error('请在完整 Xcode 中选择 macOS SDK 15 或更新版本')
    run(
      'python3',
      [
        '-c',
        'import sys; sys.exit("需要 Python 3.9+") if sys.version_info < (3, 9) else print(sys.version)',
      ],
      project,
      env,
    )
    if (
      c.arch === 'x64' &&
      spawnSync('/usr/sbin/sysctl', ['-n', 'sysctl.proc_translated'], {
        env,
        encoding: 'utf8',
      }).stdout?.trim() === '1'
    )
      throw Error('请在原生 Apple Silicon 终端中使用 arm64 版 Node.js')
  }
}
