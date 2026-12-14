import { app } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const smoke = !app.isPackaged && process.argv.includes('--ra-smoke')
if (smoke) {
  app.setPath('userData', mkdtempSync(join(tmpdir(), 're-anchor-smoke-')))
  app.commandLine.appendSwitch('disable-gpu')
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
      if (app.commandLine.hasSwitch('start-minimized')) studio.win.minimize()
      app.on('second-instance', () => {
        studio.win.show()
        studio.win.focus()
      })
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
