import { dequal } from 'dequal/lite'
import type { ConfigResult, Correction, TargetChoice } from '../contracts'
import { resolutionMessage, selectionFailure } from './correction'
import { fault } from '../bridge'
import { testPattern } from '../shared/rules'
import { applyAdvice, type Board } from './board'

export type Proposal = { before: Board; next: Board; result: ConfigResult }
export type Outcome = {
  verdict: 'accepted' | 'rejected' | 'skipped'
  // Report only a local diagnosis. Never put the user's URL, model text or target names in this field.
  reason: string
  content: string
  note?: string
  failed?: boolean
  correction?: Correction
  choices?: TargetChoice[]
  directChoice?: boolean
  accepted?: Board
}

function rejected(reason: string, detail = reason): Outcome {
  return { verdict: 'rejected', reason, content: '未修改草稿。' + detail, failed: true }
}

// The probes are strings only. No navigation and no network request.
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

function unresolved(result: ConfigResult) {
  return result.unresolved.length
    ? '未加入草稿的目标有' +
        result.unresolved.map((n) => '「' + n + '」').join('、') +
        '。' +
        resolutionMessage(result)
    : ''
}

// Never apply a generated edit until both URL and target checks have passed.
export function inspectAdvice(
  before: Board,
  result: ConfigResult,
  url: string,
  intent: string,
): Proposal | Outcome {
  if (result.status === 'clarify' || result.status === 'absent') {
    const reason = result.status === 'clarify' ? '需要补充说明。' : '当前页面未找到目标。'
    if (result.status === 'clarify' && result.choices && result.choices.length >= 2) {
      return {
        verdict: 'skipped',
        reason,
        content: result.question || '你想屏蔽哪一处？',
        choices: result.choices,
        directChoice: result.directChoice,
      }
    }
    return {
      verdict: 'skipped',
      reason,
      content: [result.reason, result.question].filter(Boolean).join('\n') || reason,
      note: '草稿保持不变。',
      failed: true,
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
  let next
  try {
    next = applyAdvice(before, result)
  } catch (error) {
    return rejected('目标引用、数量或替换范围无效。', fault(error))
  }
  if (!result.pattern && next.targets.length && !testPattern(next.route.pattern, url).matches)
    return rejected('原草稿的网址规则未覆盖当前页面。请先还原网址或说明要修改的网址范围。')
  if (dequal(before, next)) {
    const reason = '当前草稿没有变化。'
    const explaining =
      !result.pattern && !result.mask && !result.appearance && result.status === 'update'
    return {
      verdict: 'skipped',
      reason,
      content: explaining && result.reason ? result.reason : reason,
      note: explaining && result.reason ? reason : undefined,
    }
  }
  return { before, next, result }
}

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
    failed: partial,
    content: partial || !result.reason ? reason : result.reason,
    note: describe(proposal),
  }
}
