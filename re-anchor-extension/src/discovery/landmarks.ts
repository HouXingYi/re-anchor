/**
 * @file 共享的页面地标（Landmark）与导航栏 CSS 选择器常量。
 *
 * 上下游位置：
 * - 上游：基础常量定义，无外部模块依赖。
 * - 下游：被 `discovery/controls.ts`、`discovery/regions.ts`、`discovery/links.ts`、
 *   `discovery/discovery.ts`、`discovery/resolve-groups.ts` 与 `locator/structure.ts` 共享，
 *   保证元素发现、区域聚合与指纹生成对语义地标的边界定义完全一致。
 */

/** 导航类及操作条地标选择器（含标准标签与自定义组件上常见的 ARIA 角色）。 */
export const navigationSelector =
  'nav,[role=banner],[role=navigation],[role=menu],[role=menubar],[role=tablist],[role=toolbar],[role=search]'

/** 完整页面地标选择器（在导航类地标基础上扩展页眉、页脚、侧栏、分节、文章与语义区域）。 */
export const landmarkSelector =
  navigationSelector +
  ',header,footer,aside,section,article,[role=region],[role=group],[role=contentinfo],[role=complementary]'
