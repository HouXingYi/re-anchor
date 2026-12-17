/**
 * 本文件职责：
 * 为 TypeScript 提供 `*.css` 模块默认导出字符串的类型声明。
 *
 * 在本地验证/回归测试中的作用：
 * 与 `build.mjs` 中 esbuild 的 `loader: { '.css': 'text' }` 配合，
 * 使 `src/index.ts` 导入 `src/browser/fixture.css` 纯文本样式时能够通过 `tsc --noEmit` 严格类型检查。
 */
declare module '*.css' {
  const text: string
  export default text
}
