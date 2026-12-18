/**
 * 本文件职责：对 AI 返回的配置建议执行本地安全审查（网址范围防越界、单轮单目标约束、碎片化拦截）与预览后采纳/拒绝裁决。
 * 在界面/业务链路中的位置：位于 src/features/capture/model/，是 AI 对话（Analyze.tsx）将建议写入草稿画板（board.ts）前的核心审核门禁。
 */

import { dequal } from 'dequal/lite'
import type { ConfigResult, Correction, TargetChoice } from '../../../lib/contracts'
import { resolutionMessage, selectionFailure } from './correction'
import { fault } from '../../../lib/bridge'
import { testPattern } from '../../../shared/utils/rules'
import { applyAdvice, type Board } from './board'

/** 通过静态审查、等待页面实时高亮验证的 AI 临时建议提案。 */
export type Proposal = { before: Board; next: Board; result: ConfigResult }

/** AI 一轮交互的最终裁决结果，包含上报审计用的本地 verdict/reason 及前端对话展示内容。 */
export type Outcome = {
  verdict: 'accepted' | 'rejected' | 'skipped'
  // 仅记录本地诊断摘要，严禁将用户网址、模型原始回复文本或目标名称写入此审计字段
  reason: string
  content: string
  note?: string
  correction?: Correction
  choices?: TargetChoice[]
  directChoice?: boolean
  canPickReference?: boolean
  accepted?: Board
}

/** 构造一条「拒绝本次建议且不修改草稿」的标准裁决结果。 */
function rejected(reason: string, detail = reason): Outcome {
  return { verdict: 'rejected', reason, content: '未修改草稿。' + detail }
}

/**
 * 校验 AI 生成的网址正则是否安全有效：
 * 1. 必须合法且能够匹配当前正在浏览的页面；
 * 2. 除非用户在意图中明确且正向地要求覆盖所有站点，否则通过构造虚拟域名探针检测该正则是否误匹配其他域名（如漏转义点号或过度通配）。
 * 注意：探针仅做纯字符串正则匹配，不产生任何网络请求或页面跳转。
 *
 * @param pattern AI 建议的网址正则
 * @param url 当前页面网址
 * @param intent 用户输入的原始意图文本
 */
function urlProblem(pattern: string, url: string, intent: string) {
  const test = testPattern(pattern, url)
  if (!test.matches) {
    return test.error
      ? 'AI 给出的网址规则无效。' + test.error
      : 'AI 给出的网址规则没有匹配当前页面。请补充希望覆盖的网址范围，再发送。'
  }
  const explicitGlobal =
    /(?:所有|全部|任意|任何)(?:的)?(?:网站|域名|站点)|不限域名|\b(?:all|any) (?:sites|websites|domains)\b/i.test(
      intent,
    )
  // 需排除「不要影响所有网站」等否定表述，只有明确允许跨站时才跳过域名越界探测
  if (explicitGlobal && !/不要|排除|仅限|不含|别|禁止|\b(?:not|except|exclude)\b/i.test(intent))
    return
  const probe = new URL(url)
  const other = probe.hostname === 'scope-check.invalid' ? 'other.invalid' : 'scope-check.invalid'
  const remoteHosts = [other]
  if (probe.hostname.includes('.'))
    remoteHosts.push(
      probe.hostname.replaceAll('.', '-') + '.invalid',
      probe.hostname.replaceAll('.', '-'),
    )
  for (const hostname of remoteHosts) {
    probe.hostname = hostname
    if (testPattern(pattern, probe.href).matches)
      return 'AI 给出的规则还会匹配其他网站。请说明要覆盖的域名和页面，再发送。'
  }
}

/** 拼接未成功解析进草稿的目标名称及失败原因说明。 */
function unresolved(result: ConfigResult) {
  return result.unresolved.length
    ? '未加入草稿的目标有' +
        result.unresolved.map((n) => '「' + n + '」').join('、') +
        '。' +
        resolutionMessage(result)
    : ''
}

/**
 * 在「本轮画板已有 1 个当前目标」的前提下，将 AI 返回的 append 规范化为对当前目标的 replace，
 * 防止在单轮单目标交互中意外堆叠多个草稿项，并保留原有目标 ID、修订号与屏蔽方式。
 *
 * @param board 当前画板
 * @param answer AI 原始解析结果
 */
export function roundAdvice(board: Board, answer: ConfigResult): ConfigResult {
  if (
    board.targets.length !== 1 ||
    answer.status !== 'found' ||
    (answer.action && answer.action !== 'append' && answer.action !== 'replace')
  )
    return answer
  return {
    ...answer,
    action: 'replace',
    indices: answer.indices?.length === 1 && answer.indices[0] === 0 ? undefined : answer.indices,
    reason:
      !answer.picks.length || answer.action === 'replace'
        ? answer.reason
        : '已重新定位当前目标，请核对页面上的高亮范围。',
  }
}

/**
 * 对 AI 建议执行入稿前的第一道静态审查（网址安全、澄清/无结果分流、单轮单目标限制、碎片化拦截、不可变归约预演）。
 * 原则：在网址检查与后续页面目标验证双双通过之前，绝不把 AI 生成的改动写入草稿画板。
 *
 * @param before 修改前的画板
 * @param answer AI 解析结果
 * @param url 当前页面完整网址
 * @param intent 本轮用户输入意图
 * @returns 通过静态审查则返回待验证的 Proposal；否则直接返回最终 Outcome（skipped 或 rejected）
 */
export function inspectAdvice(
  before: Board,
  answer: ConfigResult,
  url: string,
  intent: string,
): Proposal | Outcome {
  const result = roundAdvice(before, answer)
  // 澄清或页面未找到目标：不改动草稿，若包含 2 个以上候选项或需要参考元素则交由前端展示追问交互
  if (result.status === 'clarify' || result.status === 'absent') {
    const reason = result.status === 'clarify' ? '需要补充说明。' : '当前页面未找到目标。'
    const canPickReference =
      result.status === 'clarify' && (result.needsReference ?? !!result.choices?.length)
    if (result.status === 'clarify' && result.choices && result.choices.length >= 2) {
      return {
        verdict: 'skipped',
        reason,
        content: result.question || '你想屏蔽哪一处？',
        choices: result.choices,
        directChoice: result.directChoice,
        ...(canPickReference && { canPickReference }),
      }
    }
    return {
      verdict: 'skipped',
      reason,
      content: [result.reason, result.question].filter(Boolean).join('\n') || reason,
      note: '草稿保持不变。',
      ...(canPickReference && { canPickReference }),
    }
  }
  if (result.pattern != null) {
    const pattern = result.pattern.trim()
    const problem = urlProblem(pattern, url, intent)
    if (problem) return rejected(problem)
  }
  if (result.status === 'found' && !result.picks.length) {
    const reason = result.issues?.length ? resolutionMessage(result) : '没有生成可验证的目标。'
    return {
      ...rejected(reason, unresolved(result) || reason + '请点选目标，或补充描述。'),
      correction: selectionFailure(result),
    }
  }
  // 本轮已有目标且用户明确想「追加/新增」另一个屏蔽目标时，引导用户先加入采集清单再开下一轮
  if (
    before.targets.length &&
    result.status === 'found' &&
    /^(?:请|请帮我|帮我)?\s*(?:再加|另加|再添加|另外添加|另新增|另行添加|追加|新增|再屏蔽)(?!\s*(?:一个|一项|一条)?(?:匹配条件|出现条件|条件|范围))/u.test(
      intent,
    )
  )
    return {
      verdict: 'skipped',
      reason: '本轮已在配置一个目标。',
      content: '请先将当前目标加入采集清单或直接保存，再开始下一轮。',
    }
  if (result.fragmented) {
    return {
      ...rejected(
        '无法核验整块范围。',
        '目前只定位到区内的几个控件。请用「选择层级」核对整块范围。',
      ),
      correction: selectionFailure(result),
    }
  }
  if (result.picks.length && result.unresolved.length)
    return rejected('目标范围核验不完整。', resolutionMessage(result))
  if (result.picks.length > 1)
    return rejected('每轮只能配置一个屏蔽目标。', '请说明这一轮要先配置哪一个目标。')
  let next
  try {
    next = applyAdvice(before, result)
  } catch (error) {
    return rejected('目标引用、数量或替换范围无效。', fault(error))
  }
  if (!result.pattern && next.targets.length && !testPattern(next.route.pattern, url).matches)
    return rejected('原草稿的网址规则未覆盖当前页面。请先还原网址或说明要修改的网址范围。')
  if (next.targets.length > 1) return rejected('每轮只能配置一个屏蔽目标。')
  if (dequal(before, next)) {
    const reason = '当前草稿没有变化。'
    const explaining = !result.pattern && !result.mask && result.status === 'update'
    return {
      verdict: 'skipped',
      reason,
      content: explaining && result.reason ? result.reason : reason,
      note: explaining && result.reason ? reason : undefined,
    }
  }
  return { before, next, result }
}

/** 汇总提案相对原画板的实质改动摘要（网址变更、增删改目标），展示在 AI 回复底部强调行。 */
function describe({ before, next, result }: Proposal) {
  const changes: string[] = []
  if (before.route.pattern !== next.route.pattern)
    changes.push(
      next.targets.length
        ? '已修改 ' + next.targets.length + ' 个目标的生效网址'
        : '生效网址已设置，等待选择目标',
    )
  const added = next.targets.length - before.targets.length
  if (added > 0) changes.push('新增 ' + added + ' 个目标')
  if (added < 0) changes.push('移除 ' + -added + ' 个目标')
  if (added >= 0) {
    const updated = next.targets.filter((t, i) => before.targets[i] && before.targets[i] !== t)
    if (updated.length) changes.push('调整了' + updated.map((t) => '「' + t.name + '」').join('、'))
  }
  if (result.unresolved.length) changes.push(unresolved(result))
  return changes.join(' · ')
}

/**
 * 结合本地实时高亮验证结果（proof）对等待中的 AI 提案做最终采纳或拒绝裁决。
 *
 * @param proposal 已通过静态审查的临时建议提案
 * @param proof 当前页面实时匹配验证状态（来自 useVerification）
 * @returns 仍在验证中返回 undefined；验证失败返回 rejected；验证通过返回带 accepted 新画板的 accepted 裁决
 */
export function reviewTargets(
  proposal: Proposal,
  proof: { problem?: string; valid?: unknown; diagnosis?: string },
): Outcome | undefined {
  const { next, result } = proposal
  if (next.targets.length) {
    if (proof.problem) return rejected(proof.diagnosis || '目标未通过本地验证。', proof.problem)
    if (!proof.valid) return
  }
  const partial = !!result.unresolved.length
  const reason = partial
    ? '仅将验证通过的目标加入草稿。'
    : next.targets.length
      ? '网址及目标已在当前页面验证。'
      : next.route.pattern !== proposal.before.route.pattern
        ? '网址已匹配当前页面，请点选要屏蔽的目标。'
        : '已移除草稿目标。'
  return {
    verdict: 'accepted',
    reason,
    accepted: next,
    content: partial || !result.reason ? reason : result.reason,
    note: describe(proposal),
  }
}
