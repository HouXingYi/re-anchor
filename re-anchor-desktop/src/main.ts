/**
 * @file Electron 桌面宿主主进程唯一入口（对应 `package.json` 中的 `"main": "dist/main.js"`）。
 *
 * 【本文件职责】
 * 1. 配置 Windows `AppUserModelID`、开发态自定义 `userData` 路径与冒烟测试独立临时目录及 GPU 开关。
 * 2. 在 `app.whenReady()` 后按运行模式分流：
 *    - 测试模式（`--ra-smoke`）：按参数分别进入核心冒烟（`testing/smoke.ts`）、后端集成回归（`testing/integration.ts`）或真实工作台 UI 端到端测试（`testing/workbench-test.ts`）；
 *    - 常规桌面模式：抢占单实例锁（支持 `--ra-activate-only` 静默唤醒探测与 `second-instance` 唤醒/开发热重启）、
 *      启动本地 `/handshake` 服务、创建 `Studio` 主窗口、在 Windows 挂载系统托盘并加载工作台界面。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程启动入口（整个桌面端进程树的根节点）。
 * - 上游启动方：Electron 可执行文件（`pnpm start` / `deploy/dev.mjs` / `deploy/local.mjs` / 便携版 `ReAnchor.exe`）。
 * - 下游依赖：`app/studio.ts`、`app/development.ts`、`browser/handshake.ts`、`system/tray.ts`、`shared/common.ts`，
 *   以及仅在未打包测试模式下动态加载的 `testing/*`（打包便携版不包含 `testing/` 目录）。
 */
import { app, type BrowserWindow } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { development } from './app/development'
import { appId } from './shared/common'
import { installWindowsTray, showWorkbench } from './system/tray'

// Windows 下尽早绑定 AppUserModelID，确保任务栏固定图标与系统托盘通知归属同一应用标识。
if (process.platform === 'win32') app.setAppUserModelId(appId)

// 仅在未打包开发/CI 环境下允许进入冒烟与端到端测试分支。
const smoke = !app.isPackaged && process.argv.includes('--ra-smoke')
if (development && process.env.RA_DEV_USER_DATA)
  app.setPath('userData', process.env.RA_DEV_USER_DATA)
if (smoke) {
  // 测试模式使用一次性临时 userData，并关闭 GPU 与遮挡节流，避免受本机登录态或无头合成器影响。
  app.setPath('userData', mkdtempSync(join(tmpdir(), 're-anchor-smoke-')))
  app.commandLine.appendSwitch('disable-gpu')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
}

app
  .whenReady()
  .then(async () => {
    if (smoke) {
      // 动态导入测试套件，保证常规生产启动与打包产物不会静态引用 testing/* 模块。
      if (process.argv.includes('--ra-page-access'))
        await (
          await import('./testing/page-access')
        ).pageAccessTest(process.argv.includes('--require-kernel'))
      else if (process.argv.includes('--ra-ui'))
        await (await import('./testing/workbench-test')).workbenchTest()
      else if (process.argv.includes('--ra-integration'))
        await (await import('./testing/integration')).integrate()
      else await (await import('./testing/smoke')).test()
      console.log('Electron smoke OK')
      app.exit(0)
    } else {
      // 单实例锁：若已有主进程存活，本次启动自动把 argv 交给既有实例的 second-instance 事件并立即退出。
      if (!app.requestSingleInstanceLock()) {
        app.quit()
        return
      }
      // 启动器仅尝试唤醒已有实例。取得锁意味着当前没有可唤醒的主进程，返回退出码 2 供外层脚本识别。
      if (!app.isPackaged && app.commandLine.hasSwitch('ra-activate-only')) {
        app.exit(2)
        return
      }
      let workbench: BrowserWindow | undefined
      let restartClient: (() => void) | undefined
      if (development) {
        // 开发模式在所有 WebContents（含主窗口与内置浏览视图）拦截 Ctrl+Shift+R 触发安全重启确认。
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
      // 记录主窗口尚未初始化完成前就收到的二次启动唤醒请求，待窗口就绪后立即前置显示。
      let activateOnReady = false
      app.on('second-instance', (_, argv) => {
        if (workbench) showWorkbench(workbench)
        else activateOnReady = true
        if (development && argv.includes('--ra-dev-restart')) restartClient?.()
      })
      // 先启动本地回环 /handshake 服务，再将其 origin 传给 Studio 供内置浏览页绑定扩展 tabId。
      const { startHandshake } = await import('./browser/handshake')
      const handshake = await startHandshake()
      app.on('will-quit', handshake.close)
      const studio = new (await import('./app/studio')).Studio(
        handshake.origin,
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
