import type { Appearance, FP, Mode, Mask, Rule, Listing, Destination, Target } from '../contracts'
export const defaultMask: Mask = 'overlay'
export const masks: Record<Mask, string> = {
  transparent: '透明屏蔽',
  overlay: '遮罩屏蔽',
  blur: '模糊屏蔽',
}
export const modes: Record<Mode, string> = {
  specific: '特定元素',
  position: '指定位置',
  many: '同类元素',
  condition: '按条件',
}
export const appearances: Record<Appearance['kind'], string> = {
  page: '页面加载后',
  region: '指定区域出现后',
  none: '不参与统计',
}
export const modeOf = (fp: FP): Mode =>
  fp.mode ?? (fp.target?.cardinality === 'one' ? 'specific' : 'many')
export function matchLabel(fp: FP) {
  const grid = fp.target?.layoutGroup
  if (!grid) return modes[modeOf(fp)]
  const side = grid.side === 'right' ? '大图右侧' : '大图左侧'
  const position =
    (grid.row ? '第 ' + grid.row + ' 行' : '') + (grid.column ? '第 ' + grid.column + ' 列' : '')
  return side + ' · ' + (position || grid.rows + ' 行 × ' + grid.columns + ' 列整块')
}
export function testPattern(pattern: string, url: string) {
  if (!pattern.trim()) return { matches: false, error: '请填写网址正则' }
  if (pattern.length > 4096) return { matches: false, error: '正则最多 4096 个字符' }
  try {
    return { matches: new RegExp(pattern).test(url), error: '' }
  } catch {
    return { matches: false, error: '正则语法错误，请检查括号、转义符与量词。' }
  }
}
export const exactPattern = (url: string) =>
  '^' + url.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&') + '$'
export const urlRules = (data: Listing, url: string) =>
  data.rules.filter((rule) => testPattern(rule.pattern, url).matches)

// Only a specific rule or target restricts where picking may begin. The
// general capture and policy entry points can still create a new rule.
export function captureConflict(
  data: Listing,
  url: string,
  destination: Destination,
): { message: string; original?: string } | undefined {
  const { policyId, replace } = destination
  const ruleId = replace?.ruleId ?? destination.ruleId
  if (policyId && !data.policies.some((p) => p.id === policyId))
    return { message: '关联的策略已删除，请取消关联后重新采集。' }
  if (!ruleId) return
  const rule = data.rules.find((r) => r.id === ruleId && (!policyId || r.policyId === policyId))
  if (!rule || (replace && !data.targets.some((t) => t.id === replace.id && t.ruleId === ruleId)))
    return { message: '关联的规则或目标已删除，请取消关联后重新采集。' }
  const matches = (value: string) => testPattern(rule.pattern, value).matches
  if (matches(url)) return
  const original = replace
    ? replace.url
    : data.targets.find((t) => t.ruleId === ruleId && matches(t.url))?.url
  return {
    message:
      '当前网址不符合「' + rule.name + '」。请打开符合规则的页面，或取消关联后采集其他页面。',
    original: original && matches(original) ? original : undefined,
  }
}

export function suggestDestination(data: Listing, url: string, selected: Destination) {
  const matched = urlRules(data, url)
  const rule =
    data.rules.find((row) => row.id === (selected.replace?.ruleId ?? selected.ruleId)) ??
    matched.find((row) => !selected.policyId || row.policyId === selected.policyId)
  return {
    policyId: rule?.policyId ?? selected.policyId ?? data.policies[0]?.id ?? '',
    ruleId: rule?.id ?? '',
  }
}
export function activeTargets(data: Listing, url: string) {
  const enabled = new Set(data.policies.filter((p) => p.enabled).map((p) => p.id))
  const rules = new Map(
    urlRules(data, url)
      .filter((r) => enabled.has(r.policyId))
      .map((r) => [r.id, r]),
  )
  return data.targets.filter((t) => t.enabled && rules.has(t.ruleId))
}
export function parentOf(data: Listing, target: Target) {
  const rule = data.rules.find((item) => item.id === target.ruleId)
  return { rule, policy: data.policies.find((item) => item.id === rule?.policyId) }
}
export function health(target: Target) {
  if (target.appearance.kind === 'none') return '不统计'
  if (target.health == null) return '暂无数据'
  return target.health + '%'
}
export function ruleLabel(rule: Rule, url: string) {
  return (testPattern(rule.pattern, url).matches ? '✓ ' : '') + rule.name
}
export function time(value?: string) {
  return value
    ? new Date(value).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—'
}
