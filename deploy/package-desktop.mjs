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
} from 'node:fs'
import { root } from './lib/paths.mjs'
import { dirname, join, basename } from 'node:path'
if (process.platform !== 'win32') throw Error('请在目标 Windows 机器上构建便携版')
const desktop = join(root, 're-anchor-desktop')
const require = createRequire(join(desktop, 'package.json'))
const source = dirname(require('electron'))
const out = join(root, 'out', 'ReAnchor-win-' + process.arch)
const app = join(out, 'resources', 'app')
const host = join(app, 're-anchor-desktop', 'dist')
const lib = join(app, 'node_modules', '@re-anchor', 'testing')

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
  copyFileSync(join(source, 'electron.exe'), join(out, 'ReAnchor.exe'))
}

function copyDesktop() {
  for (const module of [
    'browser',
    'profile',
    'common',
    'lab',
    'main',
    'preload',
    'relay-preload',
    'replay',
    'execute-path',
    'studio',
    'window-pages',
  ]) {
    copyFileSync(join(desktop, 'dist', module + '.js'), join(host, module + '.js'))
  }
  for (const file of ['smoke.js', 'integration.js', 'workbench-test.js'])
    if (existsSync(join(host, file))) throw Error('输出目录混入测试模块')
}

function copyWorkbench() {
  for (const dir of ['re-anchor-web', 're-anchor-extension'])
    cpSync(join(root, dir, 'dist'), join(app, dir, 'dist'), { recursive: true })
  prunePreviousAssets()
  cpSync(join(root, 're-anchor-testing', 'dist'), lib, { recursive: true })
  writeFileSync(
    join(lib, 'package.json'),
    JSON.stringify({ name: '@re-anchor/testing', main: 'index.cjs' }),
  )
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
