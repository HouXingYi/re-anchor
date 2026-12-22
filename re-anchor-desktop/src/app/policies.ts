/**
 * @file 访问策略编译与快照裁切区域计算模块（Electron 主进程纯逻辑）。
 *
 * 【本文件职责】
 * 1. 将后端返回的工作区策略列表（`Listing`）编译为按完整 URL 高效筛选生效目标（`ActiveTarget[]`）的闭包函数。
 * 2. 根据元素矩形、截图尺寸与页面缩放系数计算带边距且限制在视口边界内的局部裁切框 `cropArea()`。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（无副作用纯函数，可直接由 Node 单元测试加载）。
 * - 上游调用方：`browser/window-pages.ts`（同步策略后编译并注入当前 `Page`）、`browser/browser.ts`（截图裁剪与生效目标匹配）。
 * - 下游依赖：`contracts/policy` 类型契约。
 */
import type { Listing, Target } from '../../../contracts/policy'

/** 附加了所属 URL 规则正则源码的生效屏蔽目标。 */
export type ActiveTarget = Target & { pattern: string }

/**
 * 编译工作区策略清单，过滤已停用的策略/目标并预编译有效规则正则。
 * @param state 后端 `/studio` 接口返回的策略、规则与目标全量清单。
 * @returns 接收完整网页 URL 并返回所有命中规则下已启用目标列表的匹配函数。
 */
export function compilePolicies(state: Listing) {
  const enabled = new Set(state.policies.filter((p) => p.enabled).map((p) => p.id))
  const pageRules = state.rules.filter(
    (rule) => enabled.has(rule.policyId) && rule.blockPage === true,
  )
  const groups = new Map<string, { regex: RegExp; targets: ActiveTarget[] }>()
  for (const rule of state.rules) {
    if (rule.blockPage || !enabled.has(rule.policyId)) continue
    try {
      groups.set(rule.id, { regex: new RegExp(rule.pattern), targets: [] })
    } catch {
      // 单条损坏的导入正则不能阻断其他正常策略的编译与生效。
      continue
    }
  }
  for (const target of state.targets) {
    const group = groups.get(target.ruleId)
    if (group && target.enabled) group.targets.push({ ...target, pattern: group.regex.source })
  }
  const select = (url: string) => {
    const targets: ActiveTarget[] = []
    for (const group of groups.values()) if (group.regex.test(url)) targets.push(...group.targets)
    return targets
  }
  return Object.assign(select, { pageRules })
}

/**
 * 为采集到的目标元素计算带上下文留白（水平 ±50px、垂直 ±48px）的视口内裁切矩形。
 * @param rect 元素在页面 CSS 坐标系中的包围盒。
 * @param size 捕获到的视口位图像素尺寸。
 * @param scale 页面缩放倍率（如 `webContents.getZoomFactor()`）。
 * @returns 钳制在图像边界内的裁切矩形；若坐标无效或完全落在视口外则返回 `undefined`。
 */
export function cropArea(
  rect: { x: number; y: number; width: number; height: number },
  size: { width: number; height: number },
  scale: number,
) {
  if (
    ![rect.x, rect.y, rect.width, rect.height, scale].every(Number.isFinite) ||
    rect.width <= 0 ||
    rect.height <= 0
  )
    return
  const x = Math.max(0, Math.floor((rect.x - 50) * scale)),
    y = Math.max(0, Math.floor((rect.y - 48) * scale))
  const width = Math.min(size.width, Math.ceil((rect.x + rect.width + 50) * scale)) - x
  const height = Math.min(size.height, Math.ceil((rect.y + rect.height + 48) * scale)) - y
  if (width > 0 && height > 0) return { x, y, width, height }
}
