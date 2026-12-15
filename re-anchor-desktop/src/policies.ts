import type { Listing, Target } from '../../contracts/policy'

export type ActiveTarget = Target & { pattern: string }
export function compilePolicies(state: Listing) {
  const enabled = new Set(state.policies.filter((p) => p.enabled).map((p) => p.id))
  const groups = new Map<string, { regex: RegExp; targets: ActiveTarget[] }>()
  for (const rule of state.rules) {
    if (!enabled.has(rule.policyId)) continue
    try {
      groups.set(rule.id, { regex: new RegExp(rule.pattern), targets: [] })
    } catch {
      // A broken imported rule cannot prevent unrelated policies from running.
      continue
    }
  }
  for (const target of state.targets) {
    const group = groups.get(target.ruleId)
    if (group && target.enabled) group.targets.push({ ...target, pattern: group.regex.source })
  }
  return (url: string) => {
    const targets: ActiveTarget[] = []
    for (const group of groups.values()) if (group.regex.test(url)) targets.push(...group.targets)
    return targets
  }
}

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
