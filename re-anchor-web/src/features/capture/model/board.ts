/**
 * 本文件职责：定义采集工作台不可变草稿画板（Board）、保存归属路由（Route）与撤销/重做历史栈（History），并统一归约手动编辑与 AI 配置建议。
 * 在界面/业务链路中的位置：位于 src/features/capture/model/，是 Capture、Configuration、Analyze 与 publish 共享的唯一状态模型层。
 */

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
} from '../../../lib/contracts'
import {
  defaultMask,
  exactPattern,
  suggestDestination,
  testPattern,
} from '../../../shared/utils/rules'
import { candidatesOf, makeDraft, toFingerprint, type Draft } from './plan'

/** 采集画板中单条待保存（或待替换更新）的屏蔽目标条目。 */
export type Entry = {
  id?: string
  revision?: number
  name: string
  mask: Mask
  pick: PickedTarget
  fields: Draft
}

/** 采集目标的保存位置与生效网址配置（包含目标策略、网址规则、正则及共享修改范围）。 */
export type Route = {
  policyId: string
  policyName: string
  ruleId: string
  ruleName: string
  pattern: string
  expectedPattern?: string
  scope: 'current' | 'all'
}

/** 一次采集编辑会话的完整不可变画板状态。 */
export type Board = { route: Route; targets: Entry[]; active: number }

/** 支持连续键入合并的撤销/重做历史栈（最多保留 40 步历史）。 */
export type History = { past: Board[]; present: Board; future: Board[]; editing?: string }

/**
 * 将选中的既有网址规则（或新建规则）转换为 Route 的规则段字段。
 *
 * @param rule 选中的既有规则，undefined 表示新建规则
 * @param url 当前页面完整网址（新建规则时作为精确匹配默认正则与默认域名名称）
 */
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

/** 将待「重新采集」的既有已保存目标转换为可继续编辑的画板条目，并保留原 ID 与修订号。 */
function fromSaved(target: Target, url: string): Entry {
  const here = new URL(URL.canParse(url) ? url : target.url)
  const fp = target.fingerprint
  const pick: PickedTarget = {
    name: target.name,
    intent: fp.intent,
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

/**
 * 根据策略清单、当前网址和外部传入的归属去向构造一轮新的初始采集画板。
 *
 * @param data 工作台策略清单
 * @param url 当前网页完整网址
 * @param destination 指定的策略、规则或待替换目标
 */
export function initialBoard(data: Listing, url: string, destination: Destination): Board {
  const where = suggestDestination(data, url, destination)
  const rule = data.rules.find((r) => r.id === where.ruleId)
  return {
    route: { policyId: where.policyId, policyName: '我的访问策略', ...selectRule(rule, url) },
    targets: destination.replace ? [fromSaved(destination.replace, url)] : [],
    active: 0,
  }
}

/**
 * 将新画板状态压入历史栈，并清空重做分支。
 * 若传入相同的 editing 标识（如同一输入框内连续打字），会合并进当前历史步，避免逐字产生撤销点。
 *
 * @param h 当前历史栈
 * @param next 变更后的新画板
 * @param editing 可选的连续输入合并键（失焦时清除）
 */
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

/**
 * 在历史栈中执行一步撤销（back=true）或重做（back=false）。
 *
 * @param h 当前历史栈
 * @param back true 为撤销，false 为重做
 */
export function step(h: History, back: boolean): History {
  const from = back ? h.past : h.future
  if (!from.length) return h
  const present = from[from.length - 1]
  return back
    ? { past: from.slice(0, -1), present, future: [...h.future, h.present] }
    : { past: [...h.past, h.present], present, future: from.slice(0, -1) }
}

/**
 * 将一次网页点选或 AI 定位结果转换为画板条目。
 * 若传入 previous（例如重选或替换同一目标），会继承原有目标 ID、修订号与屏蔽方式。
 *
 * @param pick 点选目标载体
 * @param previous 可选的原有条目
 */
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

/**
 * 不可变地更新当前激活目标条目的部分属性。
 *
 * @param board 原画板
 * @param change 要合并到激活条目的字段补丁
 */
export function changeEntry(board: Board, change: Partial<Entry>): Board {
  return {
    ...board,
    targets: board.targets.map((x, i) => (i === board.active ? { ...x, ...change } : x)),
  }
}

/**
 * 按索引移除画板中的草稿目标，并安全修正 active 下标。
 * 既有已入库目标（存在 id）禁止在草稿内直接删除，需到访问策略页操作。
 *
 * @param board 原画板
 * @param indices 要移除的目标索引数组
 */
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

/** 将画板条目序列化为标准的提交/AI 上下文目标对象（包含编译后的元素指纹）。 */
export const toTarget = (entry: Entry) => ({
  name: entry.name.trim(),
  mask: entry.mask,
  fingerprint: toFingerprint(candidatesOf(entry.pick), entry.fields),
})

/**
 * 提取供 AI 配置助手消费的当前草稿摘要。
 * 仅当存在目标或已绑定既有规则时才携带 draft，避免空会话发送冗余上下文。
 *
 * @param board 当前画板
 */
export function forAssistant(board: Board): ConfigInput['draft'] {
  return board.targets.length || board.route.ruleId
    ? {
        targets: board.targets.map(toTarget),
        activeIndex: board.active,
        pattern: board.route.pattern,
      }
    : undefined
}

/**
 * 将 AI 返回的配置建议（ConfigResult）不可变地归约到当前画板上，与手动操作共用同一套数据结构。
 * 严格遵循增量语义：未给出的字段保持原样、不视作重置；未提及的目标不会隐式删除。
 *
 * @param board 修改前的画板
 * @param advice AI 返回并经解析的配置结果
 * @returns 若产生实质变更则返回新画板，否则原样返回原引用（避免制造空撤销步）
 */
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
  function applyMask(entry: Entry): Entry {
    const mask = advice.mask ?? entry.mask
    return mask === entry.mask ? entry : { ...entry, mask }
  }
  if (action === 'update') {
    for (const i of indices) targets[i] = applyMask(targets[i])
  } else if (advice.picks.length) {
    const replacing = action === 'replace' ? indices : []
    // 替换场景必须全量覆盖待替换目标且无未解析项，否则宁可报错保留原草稿
    if (replacing.length > advice.picks.length || (replacing.length && advice.unresolved?.length))
      throw Error(
        '新方案没有覆盖全部待替换目标。' +
          (advice.unresolved?.length ? '未找到「' + advice.unresolved.join('、') + '」。' : '') +
          '已保留原草稿。',
      )
    active = replacing[0] ?? targets.length
    advice.picks.forEach((pick, i) => {
      const pos = replacing[i] ?? targets.length
      targets[pos] = applyMask(pickedEntry(pick, targets[pos]))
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

/**
 * 校验画板的保存路由、网址正则与目标名称是否满足提交条件（含乐观锁检查：策略是否被删、原规则正则是否已变化）。
 *
 * @param board 当前画板
 * @param data 工作台最新策略清单
 * @param url 当前页面完整网址
 * @returns 首个阻断提示文案；无问题返回空串
 */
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

/**
 * 计算修改当前已有规则的网址正则时，同规则下会被波及的其他已保存目标列表。
 * 用于在底部栏提示用户选择「仅改草稿目标」还是「全部一起修改」。
 *
 * @param board 当前画板
 * @param data 工作台策略清单
 */
export function affected({ route, targets }: Board, data: Listing) {
  if (!route.ruleId || route.pattern === route.expectedPattern) return []
  return data.targets.filter(
    (t) => t.ruleId === route.ruleId && !targets.some((entry) => entry.id === t.id),
  )
}

/**
 * 将前端保存路由配置转换为后端 /captures 批量接口所需的路由字段载荷。
 *
 * @param envId 当前工作区环境 ID
 * @param r 保存路由配置
 */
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
