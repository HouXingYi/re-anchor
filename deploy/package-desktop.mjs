import { runtimePath } from './lib/runtime.mjs'
import { createRequire } from 'node:module'
import {
  cpSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  existsSync,
  realpathSync,
  readdirSync,
  unlinkSync,
  rmSync,
} from 'node:fs'
import { root } from './lib/paths.mjs'
import { buildWindowsExecutable } from './lib/windows-executable.mjs'
import { dirname, join, basename } from 'node:path'
if (process.platform !== 'win32') throw Error('请在目标 Windows 机器上构建便携版')
const desktop = join(root, 're-anchor-desktop')
const require = createRequire(join(desktop, 'package.json'))
const source = dirname(runtimePath())
const out = join(root, 'out', 'ReAnchor-win-' + process.arch)
const app = join(out, 'resources', 'app')
const host = join(app, 're-anchor-desktop', 'dist')

// Vite hashes its assets. Copying the new dist alone leaves old workbench releases in the package.
function prunePreviousAssets() {
  const assets = join(app, 're-anchor-web', 'dist', 'assets')
  if (!existsSync(assets)) return
  const expected = join(
    realpathSync(root),
    'out',
    'ReAnchor-win-' + process.arch,
    'resources',
    'app',
    're-anchor-web',
    'dist',
    'assets',
  )
  if (realpathSync(assets) !== expected) throw Error('便携版静态资源目录不在预期位置')
  const current = new Set(readdirSync(join(root, 're-anchor-web', 'dist', 'assets')))
  for (const file of readdirSync(assets, { withFileTypes: true })) {
    if (!file.isFile() || current.has(file.name)) continue
    if (/^(index|react|antd|components)-[\w-]{8}\.(js|css)$/.test(file.name))
      unlinkSync(join(assets, file.name))
  }
}

function copyRuntime() {
  mkdirSync(host, { recursive: true })
  // Electron, Chromium licences and resources. Exclude Electron's development app.
  cpSync(source, out, {
    recursive: true,
    filter: (f) => !['default_app.asar', 'electron.exe'].includes(basename(f)),
  })
  buildWindowsExecutable(
    join(source, 'electron.exe'),
    join(out, 'ReAnchor.exe'),
    join(root, 're-anchor-web', 'dist', 're-anchor.ico'),
    require('./package.json').version,
  )
}

function copyDesktop() {
  const appPath = join(
    realpathSync(root),
    'out',
    'ReAnchor-win-' + process.arch,
    'resources',
    'app',
  )
  for (const folder of [
    ['node_modules', 'playwright-core'],
    ['node_modules', '@re-anchor', 'testing'],
  ]) {
    const previous = join(app, ...folder)
    if (existsSync(previous)) {
      if (realpathSync(previous) !== join(appPath, ...folder))
        throw Error('便携版旧依赖目录不在预期位置')
      rmSync(previous, { recursive: true })
    }
  }
  for (const removed of [
    'playwright-driver',
    'replay-transport',
    'replay',
    'execute-path',
    'lab',
    'blind',
    'ai-traces',
  ]) {
    const legacy = join(host, removed + '.js')
    if (
      existsSync(legacy) &&
      realpathSync(legacy) === join(appPath, 're-anchor-desktop', 'dist', removed + '.js')
    )
      unlinkSync(legacy)
  }
  // 根据 src 源码目录树递归筛选生产模块，跳过 testing/ 目录及任何测试文件，绝不复制 dist 残留产物。
  const tests = new Set(['smoke.js', 'integration.js', 'workbench-test.js'])
  const srcRoot = join(desktop, 'src')
  const copySourceTree = (relativeDir = '') => {
    for (const entry of readdirSync(join(srcRoot, relativeDir), { withFileTypes: true })) {
      const relativePath = relativeDir ? join(relativeDir, entry.name) : entry.name
      if (entry.isDirectory()) {
        if (entry.name === 'testing') continue
        copySourceTree(relativePath)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) continue
      const file = entry.name.slice(0, -3) + '.js'
      if (tests.has(file) || file.startsWith('test-') || file.endsWith('.test.js')) continue
      const targetRelative = relativeDir ? join(relativeDir, file) : file
      const target = join(host, targetRelative)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(join(desktop, 'dist', targetRelative), target)
    }
  }
  copySourceTree()
  // 兼容层按需加载 RE2JS。便携版只携带独立的 CommonJS 入口及许可证。
  const entry = require.resolve('re2js')
  const re2 = join(app, 'node_modules', 're2js')
  mkdirSync(re2, { recursive: true })
  copyFileSync(entry, join(re2, 'index.js'))
  copyFileSync(join(dirname(entry), '..', 'LICENSE'), join(re2, 'LICENSE'))
  copyFileSync(join(desktop, 'stop.html'), join(app, 're-anchor-desktop', 'stop.html'))
  if (existsSync(join(host, 'testing'))) throw Error('输出目录混入测试模块')
  for (const file of tests) if (existsSync(join(host, file))) throw Error('输出目录混入测试模块')
}

function copyWorkbench() {
  for (const dir of ['re-anchor-web', 're-anchor-extension'])
    cpSync(join(root, dir, 'dist'), join(app, dir, 'dist'), { recursive: true })
  prunePreviousAssets()
}

function writeEntryPoint() {
  writeFileSync(
    join(app, 'package.json'),
    JSON.stringify({
      name: 're-anchor',
      version: require('./package.json').version,
      productName: 'ReAnchor',
      main: 're-anchor-desktop/dist/main.js',
    }),
  )
}
copyRuntime()
copyDesktop()
copyWorkbench()
writeEntryPoint()
console.log('Windows 未签名便携开发版', join(out, 'ReAnchor.exe'))
