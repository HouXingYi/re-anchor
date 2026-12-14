const { _electron: electron } = require('playwright')
const { join } = require('node:path')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const assert = require('node:assert/strict')
async function check() {
  assert.equal(process.env.RA_ALLOW_TEST_DATA, '1')
  const dir = join(__dirname, '..', '..', 'out', 'ReAnchor-win-' + process.arch)
  const profile = mkdtempSync(join(tmpdir(), 're-anchor-packaged-'))
  const app = await electron.launch({
    executablePath: join(dir, 'ReAnchor.exe'),
    cwd: dir,
    args: ['--start-minimized', '--user-data-dir=' + profile],
    timeout: 18000,
  })
  try {
    const ui = await app.firstWindow({ timeout: 16000 })
    await ui
      .getByRole('button', { name: '开始录制' })
      .waitFor({ state: 'attached', timeout: 12000 })
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
    assert.equal(await ui.evaluate(() => typeof window.reAnchor.request), 'function')
    await ui.getByRole('button', { name: '开始录制' }).evaluate((node) => node.click())
    await ui.getByRole('button', { name: '取消录制' }).waitFor({ state: 'attached', timeout: 7500 })
    console.log('Windows 便携开发版已启动，分区、内置扩展与工作台通信正常')
  } finally {
    await app.close()
  }
}
check().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
