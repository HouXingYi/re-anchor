/**
 * @file Windows 系统托盘管理模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 1. 提供 `showWorkbench()`，统一处理窗口恢复（解除最小化）、显示与获取焦点。
 * 2. 提供 `installWindowsTray()`，在 Windows 托盘区域挂载应用图标与右键菜单，并将主窗口点击关闭拦截为隐藏到后台托盘，
 *    同时确保显式退出（`before-quit`）、系统注销/关机（`session-end`）以及托盘被销毁时能够真正关闭进程。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程。
 * - 上游调用方：`main.ts` 在创建主窗口后调用 `installWindowsTray()`，并在 `second-instance` 事件中调用 `showWorkbench()`。
 * - 下游依赖：`app/development.ts`（获取应用图标所在的 `assets` 目录）、Electron `Tray` / `Menu` / `app`。
 */
import * as electron from 'electron'
import { join } from 'node:path'
import { assets } from '../app/development'

/**
 * 唤醒并前置显示工作台主窗口。
 * @param win 工作台 `BrowserWindow` 实例。
 */
export function showWorkbench(win: electron.BrowserWindow) {
  if (win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/**
 * 安装 Windows 系统托盘并接管主窗口关闭行为。
 * 托盘和主窗口共用同一生命周期，隐藏时保留工作台、浏览器分区及采集草稿。
 * @param win 工作台主窗口实例。
 * @param shell 可注入的 Electron 托盘相关 API 子集（默认使用真实 `electron`，便于单元测试替换）。
 */
export function installWindowsTray(
  win: electron.BrowserWindow,
  shell: Pick<typeof electron, 'app' | 'Tray' | 'Menu'> = electron,
) {
  const { app, Tray, Menu } = shell
  const icon = join(assets, 're-anchor.ico')
  const tray = new Tray(icon)
  const open = () => showWorkbench(win)
  // 标记应用是否处于合法退出流程；为 false 时关闭主窗口仅隐藏至托盘。
  let quitting = false
  // 记录首次隐藏气泡提示是否已弹出，避免每次点关闭反复打扰用户。
  let hinted = false
  const allowClose = () => {
    quitting = true
  }

  tray.setToolTip('Re:Anchor · 打开工作台')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开工作台', click: open },
      { type: 'separator' },
      { label: '退出 Re:Anchor', click: () => app.quit() },
    ]),
  )
  tray.on('click', open)
  tray.on('double-click', open)
  tray.on('balloon-click', open)

  // 系统关机、注销和显式退出必须能结束进程，不能被关闭到托盘的逻辑拦住。
  app.once('before-quit', allowClose)
  win.once('session-end', allowClose)
  win.on('close', (event) => {
    if (quitting || tray.isDestroyed()) return
    event.preventDefault()
    win.hide()
    // 隔离测试环境（RA_ALLOW_TEST_DATA=1）下静默隐藏，不弹出系统托盘气泡。
    if (!hinted && process.env.RA_ALLOW_TEST_DATA !== '1') {
      hinted = true
      tray.displayBalloon({
        title: 'Re:Anchor 正在后台运行',
        content: '单击右下角的指针图标恢复窗口，右键可退出。图标可能在「∧」里。',
        icon,
        noSound: true,
      })
    }
  })
  win.once('closed', () => {
    app.off('before-quit', allowClose)
    if (!tray.isDestroyed()) tray.destroy()
  })
}
