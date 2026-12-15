import { app, type BrowserWindow } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { traces } from './ai-traces'
import { appId } from './common'
import { installWindowsTray, showWorkbench } from './tray'

if (process.platform === 'win32') app.setAppUserModelId(appId)

const smoke = !app.isPackaged && process.argv.includes('--ra-smoke')
if (smoke) {
  app.setPath('userData', mkdtempSync(join(tmpdir(), 're-anchor-smoke-')))
  app.commandLine.appendSwitch('disable-gpu')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
}
app
  .whenReady()
  .then(async () => {
    if (smoke) {
      await traces.open(app.getPath('userData'))
      if (process.argv.includes('--ra-ui')) await (await import('./workbench-test')).workbenchTest()
      else if (process.argv.includes('--ra-integration'))
        await (await import('./integration')).integrate()
      else await (await import('./smoke')).test()
      console.log('Electron smoke OK')
      app.exit(0)
    } else {
      if (!app.requestSingleInstanceLock()) {
        app.quit()
        return
      }
      // 启动器仅尝试唤醒已有实例。取得锁意味着当前没有可唤醒的主进程。
      if (!app.isPackaged && app.commandLine.hasSwitch('ra-activate-only')) {
        app.exit(2)
        return
      }
      await traces.open(app.getPath('userData'))
      let workbench: BrowserWindow | undefined
      let activateOnReady = false
      app.on('second-instance', () => {
        if (workbench) showWorkbench(workbench)
        else activateOnReady = true
      })
      const { startFixtures } = await import('./lab')
      const site = await startFixtures().catch((e) => {
        if (e.code === 'EADDRINUSE') return startFixtures(0)
        throw e
      })
      app.on('will-quit', site.close)
      const studio = new (await import('./studio')).Studio(
        site.origin,
        app.commandLine.hasSwitch('start-minimized'),
      )
      workbench = studio.win
      if (app.commandLine.hasSwitch('start-minimized')) workbench.minimize()
      if (process.platform === 'win32') {
        try {
          installWindowsTray(workbench)
        } catch (error) {
          // 托盘创建失败仍应能够正常使用和关闭工作台。
          console.warn('系统托盘不可用，关闭窗口将退出应用', error)
        }
      }
      if (activateOnReady) showWorkbench(workbench)
      await studio.start()
    }
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
app.on('window-all-closed', () => {
  if (!smoke) app.quit()
})
