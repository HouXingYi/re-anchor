/**
 * @file Windows 任务栏图标内容寻址与重启命令单元测试（Node `node:test`）。
 *
 * 【本文件职责】
 * 验证 `taskbarDetails()` 的核心行为：
 * 1. 相同图标内容重复调用时复用同一副本路径，维持 Windows 任务栏分组稳定；
 * 2. 图标内容更新后自动切换为新内容哈希文件名以绕过系统图标缓存，但保持 `appId` 不变；
 * 3. 正确生成打包态与开发态的 `relaunchCommand` 参数格式。
 *
 * 【在测试链路中的上下游位置】
 * - 运行环境：Node.js 单元测试进程（`pnpm --filter @re-anchor/desktop run test`）。
 * - 被测产物：`dist/system/taskbar.js`（源自 `src/system/taskbar.ts`）。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { taskbarDetails } = require('../dist/system/taskbar')

test('图标更新使用新路径，同一图标重启后沿用路径和应用分组', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'ra-icons-'))
  const source = join(folder, 're-anchor.ico')
  const exe = join(folder, 'Re Anchor.exe')
  const paths = new Set([source])
  t.after(() => {
    for (const path of paths) unlinkSync(path)
    rmdirSync(join(folder, 'icons'))
    rmdirSync(folder)
  })
  /** 写入模拟源图标并调用 taskbarDetails，断言生成的副本与源字节完全一致。 */
  const create = (content, dev) => {
    writeFileSync(source, content)
    const details = taskbarDetails(source, folder, exe, dev)
    paths.add(details.appIconPath)
    assert.deepEqual(readFileSync(details.appIconPath), readFileSync(source))
    return details
  }
  const old = create('old')
  assert.deepEqual(create('old'), old)
  const updated = create('new')
  assert.notEqual(updated.appIconPath, old.appIconPath)
  assert.equal(updated.appId, old.appId)
  assert.equal(updated.relaunchCommand, `"${exe}"`)
  assert.equal(updated.appIconIndex, 0)
  const development = create('new', 're-anchor desktop')
  assert.equal(development.appIconPath, updated.appIconPath)
  assert.equal(development.relaunchCommand, `"${exe}" "re-anchor desktop"`)
})
