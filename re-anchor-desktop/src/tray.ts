import * as electron from 'electron'
import { join } from 'node:path'
import { root } from './common'

export function showWorkbench(win: electron.BrowserWindow) {
  if (win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** 托盘和主窗口共用同一生命周期，隐藏时保留工作台、浏览器分区及采集草稿。 */
export function installWindowsTray(
  win: electron.BrowserWindow,
  shell: Pick<typeof electron, 'app' | 'Tray' | 'Menu'> = electron,
) {
  const { app, Tray, Menu } = shell
  const icon = join(root, 're-anchor-web', 'dist', 're-anchor.ico')
  const tray = new Tray(icon)
  const open = () => showWorkbench(win)
  let quitting = false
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
