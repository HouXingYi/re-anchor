/**
 * @file Chrome MV3 扩展构建脚本（基于 esbuild）。
 *
 * 上下游位置：
 * - 上游：由 `package.json` 的 `build` / `test` 脚本及桌面端打包流程调用。
 * - 下游：将分层源码中的三个独立运行入口（受信任中继页 `src/relay/relay.ts`、
 *   MV3 Service Worker `src/background/worker.ts`、页面内容脚本 `src/content/content.ts`）
 *   分别打包为独立的 IIFE 产物，并直接输出到 `dist/` 根目录（`dist/relay.js`、`dist/worker.js`、`dist/content.js`），
 *   同时原样复制 `src/manifest.json` 与 `src/relay.html`，保证扩展加载清单与打包产物路径 100% 不变。
 */
import { build } from 'esbuild'
import { copyFile, mkdir } from 'node:fs/promises'

// 确保目标输出目录存在
await mkdir('dist', { recursive: true })

// 使用对象形式显式声明 entryPoints 的输出文件名，使源码按分层目录组织的同时，
// dist/ 根目录产物名仍与 manifest.json 及 relay.html 引用的路径严格一致
await build({
  entryPoints: {
    relay: 'src/relay/relay.ts',
    worker: 'src/background/worker.ts',
    content: 'src/content/content.ts',
  },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome118',
  outdir: 'dist',
  minify: false,
  legalComments: 'eof',
})

// 复制扩展清单和隐藏中继页 HTML 静态资源至 dist/ 根目录
for (const asset of ['manifest.json', 'relay.html']) await copyFile('src/' + asset, 'dist/' + asset)
