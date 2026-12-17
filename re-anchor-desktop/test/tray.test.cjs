/**
 * @file Windows 系统托盘生命周期与主窗口隐藏/退出交互单元测试（Node `node:test`）。
 *
 * 【本文件职责】
 * 通过注入模拟的 Electron `app`、`Tray` 与 `Menu`，验证 `installWindowsTray()` 的关键行为：
 * 1. 点击窗口关闭仅隐藏到后台，点击托盘或气泡可唤醒同一窗口，首次隐藏气泡提示只展示一次且静音；
 * 2. 右键菜单可恢复最小化窗口，也可通过「退出 Re:Anchor」彻底销毁窗口与托盘并解绑 `before-quit`；
 * 3. 系统会话结束（`session-end`）或托盘意外销毁时，关闭窗口直接退出防止残留无法恢复的后台窗口。
 *
 * 【在测试链路中的上下游位置】
 * - 运行环境：Node.js 单元测试进程（`pnpm --filter @re-anchor/desktop run test`）。
 * - 被测产物：`dist/system/tray.js`（源自 `src/system/tray.ts`）。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { installWindowsTray } = require('../dist/system/tray')

/**
 * 组装模拟的 `app`、`BrowserWindow` 与 `Tray` 环境并安装托盘逻辑，供各测试用例驱动事件验证。
 * @returns 包含 `{ app, win, tray }` 模拟对象的测试夹具。
 */
function setup() {
  const app = new EventEmitter()
  const win = Object.assign(new EventEmitter(), {
    visible: true,
    minimized: false,
    destroyed: false,
    focused: false,
    isDestroyed: () => win.destroyed,
    isMinimized: () => win.minimized,
    restore: () => (win.minimized = false),
    show: () => (win.visible = true),
    focus: () => (win.focused = true),
    hide() {
      win.visible = false
      win.focused = false
    },
    close() {
      let prevented = false
      win.emit('close', { preventDefault: () => (prevented = true) })
      if (!prevented) {
        win.destroyed = true
        win.emit('closed')
      }
    },
  })
  app.quit = () => {
    app.emit('before-quit')
    win.close()
  }
  let tray
  class Tray extends EventEmitter {
    constructor(icon) {
      super()
      tray = this
      this.icon = icon
      this.hints = []
      this.destroyed = false
    }
    setToolTip(text) {
      this.tooltip = text
    }
    setContextMenu(menu) {
      this.menu = menu
    }
    displayBalloon(options) {
      this.hints.push(options)
    }
    isDestroyed() {
      return this.destroyed
    }
    destroy() {
      this.destroyed = true
    }
  }
  installWindowsTray(win, { app, Tray, Menu: { buildFromTemplate: (items) => items } })
  return { app, win, tray }
}

test('关闭只隐藏，点击托盘或首次提示可恢复同一窗口，提示仅显示一次', (t) => {
  const previous = process.env.RA_ALLOW_TEST_DATA
  process.env.RA_ALLOW_TEST_DATA = '0'
  t.after(() => {
    if (previous === undefined) delete process.env.RA_ALLOW_TEST_DATA
    else process.env.RA_ALLOW_TEST_DATA = previous
  })
  const { win, tray } = setup()
  assert.match(tray.icon, /re-anchor\.ico$/)
  assert.match(tray.tooltip, /Re:Anchor/)
  for (const event of ['balloon-click', 'click', 'double-click']) {
    win.close()
    assert.equal(win.visible, false)
    assert.equal(win.destroyed, false)
    assert.equal(tray.destroyed, false)
    tray.emit(event)
    assert.ok(win.visible && win.focused)
  }
  assert.equal(tray.hints.length, 1)
  assert.equal(tray.hints[0].noSound, true)
})

test('托盘菜单可恢复最小化窗口，也能从后台彻底退出', () => {
  const { app, win, tray } = setup()
  win.minimized = true
  tray.menu.find((item) => item.label === '打开工作台').click()
  assert.equal(win.minimized, false)
  assert.ok(win.focused)
  win.close()
  tray.menu.find((item) => item.label === '退出 Re:Anchor').click()
  assert.ok(win.destroyed && tray.destroyed)
  assert.equal(app.listenerCount('before-quit'), 0)
})

test('会话结束或托盘失效时正常关闭，避免留下无法恢复的后台窗口', () => {
  for (const reason of ['session-end', 'tray-destroyed']) {
    const { app, win, tray } = setup()
    if (reason === 'session-end') win.emit('session-end')
    else tray.destroy()
    win.close()
    assert.ok(win.destroyed && tray.destroyed)
    assert.equal(app.listenerCount('before-quit'), 0)
  }
})
