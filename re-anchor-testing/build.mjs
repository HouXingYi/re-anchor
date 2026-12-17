/**
 * 本文件职责：
 * `@re-anchor/testing` 子项目的 esbuild 构建脚本，并行产出 Node 端合成测试站点服务入口
 * 与浏览器端合成站点/回归执行器脚本。
 *
 * 在本地验证/回归测试中的作用：
 * 保持 `dist/` 打包产物路径与下游约定 100% 一致：
 * - `dist/index.cjs`：Node 侧 HTTP 夹具服务器与场景/盲测数据导出入口（内联 CSS 文本）；
 * - `dist/fixture.js`：浏览器端合成履约站点交互脚本；
 * - `dist/runner.js`：浏览器端匹配器回归运行器与盲测评分脚本。
 */
import { build } from 'esbuild'

await Promise.all([
  // 打包 Node 侧合成站点服务与测试辅助导出，`.css` 以文本形式直接内联供 HTML 模板嵌入。
  build({
    entryPoints: ['src/index.ts'],
    loader: { '.css': 'text' },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    outfile: 'dist/index.cjs',
  }),
  // 打包浏览器端自执行（IIFE）运行时，显式映射产物名为 `dist/fixture.js` 与 `dist/runner.js`。
  build({
    entryPoints: {
      fixture: 'src/browser/fixture.ts',
      runner: 'src/browser/runner.ts',
    },
    platform: 'browser',
    format: 'iife',
    bundle: true,
    outdir: 'dist',
  }),
])
