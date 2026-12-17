/**
 * @file 应用多尺寸图标生成脚本（Electron 主进程工具脚本）。
 *
 * 【本文件职责】
 * 使用 Electron 内置的 `nativeImage` 对高分辨率母版图标 `assets/re-anchor.png` 进行高质量缩放，
 * 生成供工作台窗口使用的 256×256 PNG 以及包含 10 档标准分辨率的 Windows 多帧 `.ico` 文件，
 * 输出到 `re-anchor-web/public/` 供开发态与打包态统一消费。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：独立 Electron 工具进程（通过 `pnpm --filter @re-anchor/desktop run icons` 执行，保证解码与缩放算法与运行期窗口图标一致）。
 * - 上游输入：`re-anchor-desktop/assets/re-anchor.png`。
 * - 下游产物：`re-anchor-web/public/re-anchor.png` 与 `re-anchor-web/public/re-anchor.ico`（被 `app/studio.ts`、`system/tray.ts`、`system/taskbar.ts` 与 `deploy/package-desktop.mjs` 引用）。
 */
const { app, nativeImage } = require('electron')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { Data } = require('resedit')

/**
 * 读取母版 PNG，生成 256px 窗口图标与覆盖 16px~256px 共 10 档分辨率的 `.ico` 文件并落盘。
 * @throws 无法读取或解码母版图标时抛出错误。
 */
function generate() {
  const original = nativeImage.createFromPath(join(__dirname, '../assets/re-anchor.png'))
  if (original.isEmpty()) throw Error('无法读取应用图标')
  const out = join(__dirname, '../../re-anchor-web/public')
  mkdirSync(out, { recursive: true })
  const file = new Data.IconFile()
  // 依次生成 Windows 托盘、高 DPI 任务栏与大图标视图所需的全部标准尺寸帧。
  for (const size of [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]) {
    const png = original.resize({ width: size, height: size, quality: 'best' }).toPNG()
    if (size === 256) writeFileSync(join(out, 're-anchor.png'), png)
    file.icons.push({ data: Data.RawIconItem.from(png, size, size, 32) })
  }
  writeFileSync(join(out, 're-anchor.ico'), Buffer.from(file.generate()))
}

app
  .whenReady()
  .then(generate)
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
