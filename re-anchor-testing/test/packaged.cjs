const { _electron: electron } = require('playwright')
const { execFile } = require('node:child_process')
const { join, relative } = require('node:path')
const { existsSync, mkdtempSync, readFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')

const { startFixtures } = require('../dist/index.cjs')

const runExecutable = promisify(execFile)

async function verifyExecutable(dir) {
  const { Data, NtExecutable, NtExecutableResource, Resource } = await import('resedit')
  const pe = NtExecutable.from(readFileSync(join(dir, 'ReAnchor.exe')))
  const { entries } = NtExecutableResource.from(pe)
  const bundled = join(dir, 'resources', 'app', 're-anchor-web', 'dist')
  const source = join(__dirname, '..', '..', 're-anchor-web', 'public')
  const ico = readFileSync(join(source, 're-anchor.ico'))
  const png = readFileSync(join(source, 're-anchor.png'))
  assert.deepEqual(readFileSync(join(bundled, 're-anchor.ico')), ico)
  assert.deepEqual(readFileSync(join(bundled, 're-anchor.png')), png)
  const expected = Data.IconFile.from(ico)
  const group = Resource.IconGroupEntry.fromEntries(entries)[0]
  const actual = group.getIconItemsFromEntries(entries)
  assert.deepEqual(
    // A zero in the one-byte icon directory denotes 256. Read the encoded PNG's IHDR.
    actual.map((icon) => Buffer.from(icon.bin).readUInt32BE(16)),
    [16, 20, 24, 32, 40, 48, 64, 96, 128, 256],
  )
  for (const [index, icon] of actual.entries()) {
    assert.ok(Buffer.from(icon.bin).equals(Buffer.from(expected.icons[index].data.bin)))
  }
  assert.ok(Buffer.from(actual.at(-1).bin).equals(png))
  return ico
}

// DOM elements remain visible to Playwright even when their native window is hidden.
async function waitForWindow(mainWindow, visible) {
  const deadline = Date.now() + 7500
  do {
    const state = await mainWindow.evaluate((win) =>
      win.isDestroyed() ? null : { visible: win.isVisible(), minimized: win.isMinimized() },
    )
    assert.ok(state, '关闭后必须保留原工作台窗口')
    if (state.visible === visible && (!visible || !state.minimized)) return
    await delay(75)
  } while (Date.now() < deadline)
  assert.fail(visible ? '工作台未恢复显示' : '关闭后工作台未隐藏至托盘')
}

async function verifyTrayRestore(app, ui, dir, profileArg) {
  const mainWindow = await app.browserWindow(ui)
  const windowId = await mainWindow.evaluate((win) => win.id)
  const start = ui.getByTestId('pick')
  const cancel = ui.getByRole('button', { name: '取消点选' })
  await waitForWindow(mainWindow, true)
  await start.click({ timeout: 7500 })
  await cancel.waitFor({ state: 'visible', timeout: 7500 })

  // BrowserWindow.close() exercises the native title-bar close event.
  await mainWindow.evaluate((win) => win.close())
  await waitForWindow(mainWindow, false)
  assert.equal(app.process().exitCode, null, '关闭工作台后主进程应继续运行')
  assert.equal(ui.isClosed(), false, '隐藏时必须保留点选页面')

  // The second launch must notify the original instance and exit successfully.
  await runExecutable(join(dir, 'ReAnchor.exe'), [profileArg], { cwd: dir, timeout: 12000 })
  await waitForWindow(mainWindow, true)
  const visibleWindows = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((win) => win.isVisible())
      .map((win) => win.id),
  )
  assert.deepEqual(visibleWindows, [windowId], '再次启动应只唤醒原工作台')
  await cancel.click({ timeout: 7500 })
  await start.waitFor({ state: 'visible', timeout: 7500 })
}

async function check() {
  assert.equal(process.env.RA_ALLOW_TEST_DATA, '1')
  const dir = join(__dirname, '..', '..', 'out', 'ReAnchor-win-' + process.arch)
  const icon = await verifyExecutable(dir)
  const profile = mkdtempSync(join(tmpdir(), 're-anchor-packaged-'))
  const profileArg = '--user-data-dir=' + profile
  const site = await startFixtures(0)
  let app
  let launcher
  try {
    app = await electron.launch({
      executablePath: join(dir, 'ReAnchor.exe'),
      cwd: dir,
      args: [profileArg],
      timeout: 18000,
    })
    launcher = app.process()
    const ui = await app.firstWindow({ timeout: 16000 })
    await ui.getByTestId('login-name').fill('便携版验收', { timeout: 12000 })
    await ui.getByTestId('login-submit').click()
    await ui.getByLabel('网页地址').fill(site.origin + '/', { timeout: 12000 })
    await ui.getByRole('button', { name: '打开网页' }).click()
    await ui.getByTestId('pick').waitFor({ state: 'attached', timeout: 12000 })
    const brand = ui.locator('img[src*="re-anchor"]')
    await brand.waitFor({ state: 'visible' })
    assert.equal(await brand.evaluate((image) => image.naturalWidth), 256)
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
    const userData = await app.evaluate(({ app }) => app.getPath('userData'))
    assert.equal(relative(profile, userData), '', '打包验证必须使用隔离的用户目录')
    const key = createHash('sha256').update(icon).digest('hex').slice(0, 16)
    const taskbar = readFileSync(join(userData, 'icons', 're-anchor-' + key + '.ico'))
    assert.ok(taskbar.equals(icon), 'Windows 任务栏必须使用新图标对应的资源')
    assert.equal(await ui.evaluate(() => typeof window.reAnchor.request), 'function')
    await verifyTrayRestore(app, ui, dir, profileArg)
    assert.deepEqual(
      (await ui.locator('nav button').allTextContents()).map((name) => name.trim()),
      ['浏览与采集', '访问策略'],
    )
    const resources = join(dir, 'resources', 'app')
    assert.equal(existsSync(join(resources, 'node_modules', '@re-anchor', 'testing')), false)
    assert.equal(existsSync(join(resources, 're-anchor-desktop', 'dist', 'lab.js')), false)
  } finally {
    await app?.close()
    site.close()
  }
  assert.equal(launcher.exitCode, 0, '主动退出时主进程应正常结束')
  console.log(
    'Windows 便携开发版已通过图标、工作台通信、双模块菜单、托盘隐藏、再次启动恢复点选与退出检查',
  )
}
check().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
