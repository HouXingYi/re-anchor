/**
 * @fileoverview `@re-anchor/matcher` 唯一公开入口（Public Barrel）。
 *
 * 本文件职责：
 * - 统一对外暴露 SDK 的全部公开 API：指纹编译（`compile`）、单次查询（`query`）、
 *   持续观察（`observe`）、组合门面对象（`matcher`）、本地 DOM 适配器工厂（`createDOMAdapter`），
 *   以及供采集端和上层应用复用的区域/布局组/悬浮面板/DOM 特征判定工具与完整类型定义。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：外部业务接入方、浏览器扩展及测试/基准套件（经由 `dist/index.js` 导入）。
 * - 下游：汇聚转发 `src/types.ts`、`src/core/*`、`src/dom/*` 与 `src/matchers/*` 的公开符号。
 */

import { compile } from './core/compiler.js'
import type { Delta, Mode, Plan, RootAdapter } from './types.js'

export * from './types.js'
export { compile, sdkVersion, MatcherError } from './core/compiler.js'
export { createDOMAdapter } from './dom/adapter.js'
export { resolveRegion } from './dom/scope.js'
export { adjacentGrid, layoutBounds, layoutSize, resolveLayoutGroup } from './matchers/layout.js'
export { isExcludedPopupSurface, isPopupPanel, locatePopup, popupBounds } from './matchers/popup.js'
export { accessibleName, roleOf, visible, satisfies as matchesFeature } from './dom/dom.js'

/**
 * 对指定适配器执行一次异步匹配查询。
 *
 * 兼容同步本地适配器（`LocalRootAdapter`）与异步远端/跨框架适配器（`RootAdapter`）。
 *
 * @param plan 经 `compile` 生成的不可变执行计划
 * @param root 目标文档根适配器
 * @param mode 查询模式，默认 `'verify'`（完整核验并输出诊断证据）
 * @returns 本次匹配评估结果
 */
export async function query(plan: Plan, root: RootAdapter, mode: Mode = 'verify') {
  return root.query(plan, mode)
}

/**
 * 订阅指定执行计划在目标根上的匹配变化。
 *
 * 首次建立订阅时会立即评估并回调首帧，后续仅在决策状态、命中目标集合或缺失行发生变化时推送 `Delta`。
 *
 * @param plan 经 `compile` 生成的不可变执行计划
 * @param root 目标文档根适配器
 * @param callback 每次结果变化时触发的回调函数
 * @returns 取消订阅函数；页面卸载或规则撤除时应调用以释放观察器与事件监听
 */
export function observe(plan: Plan, root: RootAdapter, callback: (delta: Delta) => void) {
  return root.observe(plan, callback)
}

/**
 * SDK 顶层门面对象，聚合 `compile`、`query` 与 `observe` 三个核心入口。
 */
export const matcher = { compile, query, observe }
