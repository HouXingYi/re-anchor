/**
 * 本文件职责：
 * Windows 便携打包产物（`out/ReAnchor-win-<arch>/ReAnchor.exe`）的端到端验收脚本。
 *
 * 在本地验证/回归测试中的作用：
 * 由发布验收流程（`deploy/local.mjs --check-package`）在隔离测试环境下调用，全面核查：
 * 1. PE 可执行文件内嵌的多尺寸图标资源与源码 `re-anchor.ico`/`re-anchor.png` 字节级一致；
 * 2. 打包版以隔离 `--user-data-dir` 启动后的登录、工作台 IPC 桥接、网页加载与双模块菜单展示；
 * 3. 原生窗口关闭后自动隐藏至系统托盘并保持点选状态，二次启动 `ReAnchor.exe` 能单实例唤醒原窗口；
 * 4. 开发期夹具包（`@re-anchor/testing`）与实验室脚本（`lab.js`）未被打入最终发布资源目录。
 */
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

/**
 * 解析打包后的 Windows PE 文件 `ReAnchor.exe` 图标资源与静态前端图标资源，
 * 逐项比对 10 档分辨率（16–256px）及每帧原始字节是否与仓库源图标完全一致。
 *
 * @param dir - Windows 便携版输出目录路径。
 * @returns 校验通过的源 `re-anchor.ico` 二进制 Buffer，供后续核对任务栏图标缓存。
 */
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
    // 单字节图标目录项中 0 表示 256px，此处直接读取每帧内置 PNG 的 IHDR 宽度字段校验全部 10 档尺寸。
    actual.map((icon) => Buffer.from(icon.bin).readUInt32BE(16)),
    [16, 20, 24, 32, 40, 48, 64, 96, 128, 256],
  )
  for (const [index, icon] of actual.entries()) {
    assert.ok(Buffer.from(icon.bin).equals(Buffer.from(expected.icons[index].data.bin)))
  }
  assert.ok(Buffer.from(actual.at(-1).bin).equals(png))
  return ico
}

/**
 * 轮询等待 Electron 原生主窗口进入指定的可见/隐藏状态（超时 7.5 秒）。
 * 注意：即使原生窗口已隐藏，DOM 元素对 Playwright 仍呈可见态，因此必须通过主进程 `BrowserWindow` API 核查。
 *
 * @param mainWindow - Playwright 封装的 Electron `BrowserWindow` 句柄。
 * @param visible - 期望的窗口可见性（`true` 为显示且未最小化，`false` 为已隐藏至托盘）。
 */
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

/**
 * 验证“点选中关闭窗口 -> 隐藏至托盘 -> 二次启动唤醒原实例 -> 保留原窗口与点选状态”完整链路。
 *
 * @param app - Playwright 启动的 Electron 应用句柄。
 * @param ui - 工作台主窗口 Playwright Page 对象。
 * @param dir - Windows 便携版输出目录路径。
 * @param profileArg - 传递给二次启动进程的隔离 `--user-data-dir=...` 参数。
 */
async function verifyTrayRestore(app, ui, dir, profileArg) {
  const mainWindow = await app.browserWindow(ui)
  const windowId = await mainWindow.evaluate((win) => win.id)
  const start = ui.getByTestId('pick')
  const cancel = ui.getByRole('button', { name: '取消点选' })
  await waitForWindow(mainWindow, true)
  await start.click({ timeout: 7500 })
  await cancel.waitFor({ state: 'visible', timeout: 7500 })

  // 调用 `BrowserWindow.close()` 真实触发原生标题栏关闭事件，验证窗口仅隐藏而不销毁进程。
  await mainWindow.evaluate((win) => win.close())
  await waitForWindow(mainWindow, false)
  assert.equal(app.process().exitCode, null, '关闭工作台后主进程应继续运行')
  assert.equal(ui.isClosed(), false, '隐藏时必须保留点选页面')

  // 二次启动可执行文件必须将焦点转交给原单实例并正常退出，且只恢复同一个主窗口 ID。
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

async function verifyPageAccess(app, ui, origin) {
  const native = await app.evaluate(({ webContents }) => {
    const wc = webContents
      .getAllWebContents()
      .find((wc) => wc.getURL().startsWith('http://127.0.0.1:'))
    return (
      typeof wc?.matchPageAccessRule === 'function' && typeof wc.setPageAccessRules === 'function'
    )
  })
  if (process.env.RA_REQUIRE_KERNEL === '1') assert.ok(native, '便携包缺少定制内核')
  await ui.getByTestId('block-current').click()
  await ui.getByLabel('新策略名称').fill('便携版整页验收')
  await ui.getByTestId('save-page').click()
  await ui
    .getByText(native ? /命中整页屏蔽规则/ : /缺少 Re:Anchor 定制内核/)
    .first()
    .waitFor()
  const waitGuest = async (blocked) => {
    for (let t = 0; t < 100; t++) {
      const ready = await app.evaluate(
        ({ webContents }, { blocked, origin }) =>
          webContents
            .getAllWebContents()
            .some(
              (wc) =>
                !wc.isLoadingMainFrame() &&
                (blocked
                  ? wc.getURL().includes('/stop.html?ticket=') &&
                    wc.getTitle() === '访问受限 · Re:Anchor'
                  : wc.getURL() === origin + '/?allowed=1'),
            ),
        { blocked, origin },
      )
      if (ready) return
      await delay(100)
    }
    assert.fail(blocked ? '便携版未打开受限页' : '便携版未放行其他地址')
  }
  await waitGuest(true)
  if (native) {
    const navigate = async (url) => {
      await ui.getByLabel('页面地址').fill(url)
      await ui.getByLabel('页面地址').press('Enter')
    }
    await navigate(origin + '/?allowed=1')
    await waitGuest(false)
    await navigate(origin + '/')
    await waitGuest(true)
  }
  console.log(native ? '便携版定制内核拦截、放行和再次拦截通过' : '便携版严格模式通过')
}

/**
 * 打包产物验收主入口：依次执行图标资源检验、便携应用冷启动、合成页面加载、
 * 任务栏图标缓存校验、托盘隐藏与单实例恢复验证、菜单结构核查以及发布包纯净度检查。
 */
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
    // 登录并加载本地合成站点，等待点选按钮就绪以确认浏览器视图与扩展桥接正常。
    await ui.getByTestId('login-name').fill('便携版验收', { timeout: 12000 })
    await ui.getByTestId('login-submit').click()
    await ui.getByLabel('网页地址').fill(site.origin + '/', { timeout: 12000 })
    await ui.getByRole('button', { name: '打开网页' }).click()
    await ui.getByTestId('pick').waitFor({ state: 'attached', timeout: 12000 })

    // 校验品牌图标、打包态标志、隔离用户数据目录及按图标哈希落盘的任务栏 `.ico` 文件。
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
    await verifyPageAccess(app, ui, site.origin)

    // 核查发布版仅暴露生产双模块菜单，且打包产物不包含开发测试包与实验室脚本。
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
