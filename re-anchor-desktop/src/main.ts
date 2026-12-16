import { app, type BrowserWindow } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { development } from './development'
import { appId } from './common'
import { installWindowsTray, showWorkbench } from './tray'

if (process.platform === 'win32') app.setAppUserModelId(appId)

const smoke = !app.isPackaged && process.argv.includes('--ra-smoke')
if (development && process.env.RA_DEV_USER_DATA)
  app.setPath('userData', process.env.RA_DEV_USER_DATA)
if (smoke) {
  app.setPath('userData', mkdtempSync(join(tmpdir(), 're-anchor-smoke-')))
  app.commandLine.appendSwitch('disable-gpu')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
}
app
  .whenReady()
  .then(async () => {
    if (smoke) {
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
      let workbench: BrowserWindow | undefined
      let restartClient: (() => void) | undefined
      if (development) {
        app.on('web-contents-created', (_, contents) => {
          contents.on('before-input-event', (event, input) => {
            if (
              input.type === 'keyDown' &&
              input.control &&
              input.shift &&
              input.code === 'KeyR' &&
              !input.isAutoRepeat
            ) {
              event.preventDefault()
              restartClient?.()
            }
          })
        })
      }
      let activateOnReady = false
      app.on('second-instance', (_, argv) => {
        if (workbench) showWorkbench(workbench)
        else activateOnReady = true
        if (development && argv.includes('--ra-dev-restart')) restartClient?.()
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
      restartClient = () => studio.restartClient()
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
