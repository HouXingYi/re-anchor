import { compile } from './compiler.js'
import type { Delta, Mode, Plan, RootAdapter } from './types.js'

export * from './types.js'
export { compile, sdkVersion, MatcherError } from './compiler.js'
export { createDOMAdapter } from './adapter.js'
export { resolveRegion } from './scope.js'
export { adjacentGrid, layoutBounds, layoutSize, resolveLayoutGroup } from './layout.js'
export { isExcludedPopupSurface, isPopupPanel, locatePopup, popupBounds } from './popup.js'
export { accessibleName, roleOf, visible, satisfies as matchesFeature } from './dom.js'

export async function query(plan: Plan, root: RootAdapter, mode: Mode = 'verify') {
  return root.query(plan, mode)
}
export function observe(plan: Plan, root: RootAdapter, callback: (delta: Delta) => void) {
  return root.observe(plan, callback)
}
export const matcher = { compile, query, observe }
