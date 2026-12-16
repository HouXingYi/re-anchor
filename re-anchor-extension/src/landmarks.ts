// 发现和指纹生成共享地标范围。ARIA 角色也可能出现在自定义组件上。
export const navigationSelector =
  'nav,[role=banner],[role=navigation],[role=menu],[role=menubar],[role=tablist],[role=toolbar],[role=search]'
export const landmarkSelector =
  navigationSelector +
  ',header,footer,aside,section,article,[role=region],[role=group],[role=contentinfo],[role=complementary]'
