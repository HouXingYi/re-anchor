import assert from 'node:assert/strict'
import test from 'node:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  realpathSync,
  chmodSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { activate, argsFor, unpack } from './build.mjs'
import { download } from './source.mjs'
import { kernel, layout, lock, project, run } from './config.mjs'
import { executable, selectedRuntime } from '../../deploy/lib/runtime.mjs'

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), 're-anchor-kernel-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}
const version = lock.electron.version
test('retry interrupted downloads twice and report persistent failures', () => {
  let count = 0
  const wait = []
  const task = () => {
    if (++count < 3) throw Error('timeout')
    return 'ok'
  }
  assert.equal(
    download(task, (ms) => wait.push(ms)),
    'ok',
  )
  assert.deepEqual(wait, [3000, 6000])
  let failures = 0
  assert.throws(
    () =>
      download(
        () => {
          failures++
          throw Error('offline')
        },
        () => {},
      ),
    /offline/,
  )
  assert.equal(failures, 3)
})
function fixture(dir, platform, v = version) {
  const path = executable(dir, platform)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, 'test')
  writeFileSync(join(dir, 'version'), 'v' + v + '\n')
  return path
}

test('the patch and desktop dependency match the pinned source', () => {
  for (const repo of Object.values(lock)) assert.match(repo.revision, /^[a-f0-9]{40}$/)
  assert.equal(
    JSON.parse(readFileSync(join(project, 're-anchor-desktop', 'package.json'))).devDependencies
      .electron,
    version,
  )
  const data = readFileSync(join(kernel, 'electron-' + version + '.patch'), 'utf8')
  assert.ok(data.includes('ElectronNavigationThrottle'))
  assert.ok(!data.includes('\r'))
})

for (const [platform, arch] of [
  ['darwin', 'arm64'],
  ['darwin', 'x64'],
  ['win32', 'x64'],
]) {
  test(
    platform + ' ' + arch + ' selects the native toolchain, arguments and installed binary',
    (t) => {
      const home = sandbox(t)
      const c = layout('cache', platform, arch)
      const win = platform === 'win32'
      assert.equal(c.gn, join(c.src, 'buildtools', win ? 'win' : 'mac', win ? 'gn.exe' : 'gn'))
      assert.equal(c.ninja, join(c.src, 'third_party', 'ninja', win ? 'ninja.exe' : 'ninja'))
      const args = argsFor(c)
      assert.ok(args.includes('target_cpu = "' + arch + '"'))
      assert.ok(args.includes('override_electron_version = "' + version + '"'))
      const current = () => selectedRuntime(home, version, platform, arch)
      assert.equal(current(), undefined)
      let expected
      activate(
        c,
        home,
        (dir) => {
          expected = fixture(dir, platform)
        },
        (dir) => {
          assert.equal(current(), undefined)
          assert.equal(selectedRuntime(home, version, platform, arch, dir), expected)
        },
      )
      assert.equal(current(), expected)
      assert.ok(
        expected.endsWith(
          win ? 'electron.exe' : join('Electron.app', 'Contents', 'MacOS', 'Electron'),
        ),
      )
      assert.throws(
        () => selectedRuntime(home, version, platform, arch === 'arm64' ? 'x64' : 'arm64'),
        /不匹配/,
      )
      assert.throws(() => selectedRuntime(home, '0.0.0', platform, arch), /不匹配/)
    },
  )
}

test('failed extraction, mismatched version and failed smoke test preserve the previous installation', (t) => {
  const home = sandbox(t)
  const c = layout('cache', 'win32', 'x64')
  const legacy = version + '-' + 'a'.repeat(32)
  const old = fixture(join(home, legacy), 'win32')
  writeFileSync(join(home, 'active.txt'), legacy)
  const current = () => selectedRuntime(home, version, 'win32', 'x64')
  assert.equal(current(), old)
  assert.throws(() => activate(c, home, () => {}, assert.fail), /版本不符/)
  assert.throws(
    () => activate(c, home, (dir) => fixture(dir, 'win32', '0.1.0'), assert.fail),
    /版本不符/,
  )
  assert.throws(
    () =>
      activate(
        c,
        home,
        (dir) => fixture(dir, 'win32'),
        () => {
          assert.equal(current(), old)
          throw Error('smoke failed')
        },
      ),
    /smoke failed/,
  )
  assert.equal(current(), old)
  activate(
    c,
    home,
    (dir) => fixture(dir, 'win32'),
    () => {},
  )
  assert.notEqual(current(), old)
  assert.ok(existsSync(old))
})

test('reject unsupported hosts, ambiguous build paths, damaged or unsafe active pointers', (t) => {
  for (const pair of [
    ['linux', 'x64'],
    ['win32', 'arm64'],
    ['darwin', 'ia32'],
  ])
    assert.throws(() => layout('cache', ...pair))
  assert.throws(() => layout('space path', 'darwin', 'arm64'))
  const home = sandbox(t)
  writeFileSync(join(home, 'active.txt'), '../elsewhere')
  assert.throws(() => selectedRuntime(home, version, 'win32', 'x64'), /不匹配/)
})

test('missing activated binary falls back to stock, explicit overrides still fail', (t) => {
  const home = sandbox(t)
  writeFileSync(join(home, 'active.txt'), version + '-win32-x64-' + 'b'.repeat(32))
  assert.equal(selectedRuntime(home, version, 'win32', 'x64'), undefined)
  assert.throws(() => selectedRuntime(home, version, 'win32', 'x64', join(home, 'absent')), /缺失/)
})

test(
  'macOS ditto preserves executable permissions and framework symlinks',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const home = sandbox(t)
    const src = join(home, 'in')
    const out = join(home, 'out')
    const binary = fixture(src, 'darwin')
    chmodSync(binary, 0o755)
    symlinkSync('Electron', join(dirname(binary), 'alias'))
    const zip = join(home, 'dist.zip')
    run('/usr/bin/ditto', ['-c', '-k', src, zip], home, process.env)
    unpack({ win: false, zip }, out, process.env)
    const dest = executable(out, 'darwin')
    assert.ok(statSync(dest).mode & 0o111)
    assert.equal(realpathSync(join(dirname(dest), 'alias')), realpathSync(dest))
  },
)
