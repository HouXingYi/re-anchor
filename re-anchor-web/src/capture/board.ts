import { dequal } from 'dequal/lite'
import type {
  ConfigInput,
  ConfigResult,
  Destination,
  Listing,
  Mask,
  PickedTarget,
  Rule,
  Target,
} from '../contracts'
import { defaultMask, exactPattern, suggestDestination, testPattern } from '../shared/rules'
import { candidatesOf, makeDraft, toFingerprint, type Draft } from './plan'

export type Entry = {
  id?: string
  revision?: number
  name: string
  mask: Mask
  pick: PickedTarget
  fields: Draft
}
export type Route = {
  policyId: string
  policyName: string
  ruleId: string
  ruleName: string
  pattern: string
  expectedPattern?: string
  scope: 'current' | 'all'
}
export type Board = { route: Route; targets: Entry[]; active: number }
export type History = { past: Board[]; present: Board; future: Board[]; editing?: string }

export function selectRule(
  rule: Rule | undefined,
  url: string,
): Pick<Route, 'ruleId' | 'ruleName' | 'pattern' | 'scope' | 'expectedPattern'> {
  return {
    ruleId: rule?.id || '',
    ruleName: rule?.name || (URL.canParse(url) ? new URL(url).hostname : ''),
    expectedPattern: rule?.pattern,
    pattern: rule?.pattern || exactPattern(url),
    scope: 'current',
  }
}

function fromSaved(target: Target, url: string): Entry {
  const here = new URL(URL.canParse(url) ? url : target.url)
  const fp = target.fingerprint
  const pick: PickedTarget = {
    name: target.name,
    intent: fp.intent,
    appearance: target.appearance,
    fingerprint: { ...fp, scope: { ...fp.scope, origin: here.origin, pathPrefix: here.pathname } },
    candidates: [],
  }
  return {
    id: target.id,
    revision: target.revision,
    name: target.name,
    mask: target.mask,
    pick,
    fields: makeDraft(pick),
  }
}

export function initialBoard(data: Listing, url: string, destination: Destination): Board {
  const where = suggestDestination(data, url, destination)
  const rule = data.rules.find((r) => r.id === where.ruleId)
  return {
    route: { policyId: where.policyId, policyName: '我的访问策略', ...selectRule(rule, url) },
    targets: destination.replace ? [fromSaved(destination.replace, url)] : [],
    active: 0,
  }
}

// Selecting a tab is navigation only. Coalesce consecutive keystrokes in the same input.
export function commit(h: History, next: Board, editing?: string): History {
  if (dequal(h.present, next)) return h
  const continuing = !!editing && editing === h.editing
  return {
    past: continuing ? h.past : [...h.past.slice(-39), h.present],
    present: next,
    future: [],
    editing,
  }
}
export function step(h: History, back: boolean): History {
  const from = back ? h.past : h.future
  if (!from.length) return h
  const present = from[from.length - 1]
  return back
    ? { past: from.slice(0, -1), present, future: [...h.future, h.present] }
    : { past: [...h.past, h.present], present, future: from.slice(0, -1) }
}

export function pickedEntry(pick: PickedTarget, previous?: Entry): Entry {
  const fields = makeDraft(pick)
  return {
    id: previous?.id,
    revision: previous?.revision,
    name: (pick.name || fields.intent || '屏蔽目标').slice(0, 160),
    mask: previous?.mask ?? defaultMask,
    pick,
    fields,
  }
}

export function changeEntry(board: Board, change: Partial<Entry>): Board {
  return {
    ...board,
    targets: board.targets.map((x, i) => (i === board.active ? { ...x, ...change } : x)),
  }
}

export function removeEntries(board: Board, indices: number[]): Board {
  if (indices.some((i) => board.targets[i]?.id)) throw Error('已有目标请到访问策略中删除。')
  const targets = board.targets.filter((_, i) => !indices.includes(i))
  const selected = targets.indexOf(board.targets[board.active])
  return {
    ...board,
    targets,
    active: selected < 0 ? Math.max(0, Math.min(board.active, targets.length - 1)) : selected,
  }
}

export const toTarget = (entry: Entry) => ({
  name: entry.name.trim(),
  mask: entry.mask,
  appearance: entry.fields.appearance,
  fingerprint: toFingerprint(candidatesOf(entry.pick), entry.fields),
})

export function forAssistant(board: Board): ConfigInput['draft'] {
  return board.targets.length || board.route.ruleId
    ? {
        targets: board.targets.map(toTarget),
        activeIndex: board.active,
        pattern: board.route.pattern,
      }
    : undefined
}

// AI edits are reduced against the same immutable board as manual edits. Never
// infer that a missing field means reset, or that an absent target means delete.
export function applyAdvice(board: Board, advice: ConfigResult): Board {
  if (advice.status === 'clarify' || advice.status === 'absent') return board
  const action = advice.action ?? (advice.picks.length ? 'append' : 'update')
  const indices = advice.indices?.length
    ? [...new Set(advice.indices)]
    : board.targets.length
      ? [board.active]
      : []
  if (indices.some((i) => !Number.isInteger(i) || !board.targets[i]))
    throw Error('目标编号已变化，未修改草稿。')
  if (action === 'remove') return removeEntries(board, indices)
  const targets = board.targets.slice()
  let active = board.active
  function applyFields(entry: Entry): Entry {
    const mask = advice.mask ?? entry.mask
    const appearance = advice.appearance ?? entry.fields.appearance
    if (mask === entry.mask && dequal(appearance, entry.fields.appearance)) return entry
    return { ...entry, mask, fields: { ...entry.fields, appearance } }
  }
  if (action === 'update') {
    for (const i of indices) targets[i] = applyFields(targets[i])
  } else if (advice.picks.length) {
    const replacing = action === 'replace' ? indices : []
    if (replacing.length > advice.picks.length || (replacing.length && advice.unresolved?.length))
      throw Error(
        '新方案没有覆盖全部待替换目标。' +
          (advice.unresolved?.length ? '未找到「' + advice.unresolved.join('、') + '」。' : '') +
          '已保留原草稿。',
      )
    active = replacing[0] ?? targets.length
    advice.picks.forEach((pick, i) => {
      const pos = replacing[i] ?? targets.length
      targets[pos] = applyFields(pickedEntry(pick, targets[pos]))
    })
  } else return board
  if (targets.length > 32) throw Error('一次最多保存 32 个目标，请分批采集。')
  const pattern = advice.pattern?.trim()
  const route =
    pattern && pattern !== board.route.pattern
      ? { ...board.route, pattern, scope: 'current' as const }
      : board.route
  if (
    route === board.route &&
    targets.length === board.targets.length &&
    targets.every((entry, i) => entry === board.targets[i])
  )
    return board
  return { route, targets, active }
}

export function routeProblem({ route, targets }: Board, data: Listing, url: string) {
  if (!targets.length) return '请点选目标或发送描述。'
  const test = testPattern(route.pattern, url)
  if (!test.matches) return test.error || '网址规则未匹配当前页面，请调整生效范围。'
  if (!route.policyId && !route.policyName.trim()) return '请填写新策略名称。'
  if (!route.ruleId && !route.ruleName.trim()) return '请填写网址规则名称。'
  if (route.policyId && !data.policies.some((p) => p.id === route.policyId))
    return '策略已删除，请改选保存位置。'
  if (
    route.ruleId &&
    data.rules.find((r) => r.id === route.ruleId && r.policyId === route.policyId)?.pattern !==
      route.expectedPattern
  )
    return '原网址规则已变更，请重新选择。'
  if (targets.some((t) => !t.name.trim())) return '请为每个目标填写名称。'
  return ''
}

export function affected({ route, targets }: Board, data: Listing) {
  if (!route.ruleId || route.pattern === route.expectedPattern) return []
  return data.targets.filter(
    (t) => t.ruleId === route.ruleId && !targets.some((entry) => entry.id === t.id),
  )
}

export function routePayload(envId: string, r: Route) {
  return {
    envId,
    ...(r.policyId ? { policyId: r.policyId } : { policyName: r.policyName.trim() }),
    ...(r.ruleId ? { ruleId: r.ruleId, expectedPattern: r.expectedPattern } : {}),
    ruleName: r.ruleName.trim(),
    pattern: r.pattern,
    scope: r.scope,
  }
}
