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
  correction?: Correction
  choices?: TargetChoice[]
  directChoice?: boolean
  canPickReference?: boolean
  accepted?: Board
}

function rejected(reason: string, detail = reason): Outcome {
  return { verdict: 'rejected', reason, content: '未修改草稿。' + detail }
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

export function roundAdvice(board: Board, answer: ConfigResult): ConfigResult {
  if (
    board.targets.length !== 1 ||
    answer.status !== 'found' ||
    !answer.picks.length ||
    (answer.action && answer.action !== 'append' && answer.action !== 'replace')
  )
    return answer
  return {
    ...answer,
    action: 'replace',
    indices: answer.indices?.length === 1 && answer.indices[0] === 0 ? undefined : answer.indices,
    reason:
      answer.action === 'replace' ? answer.reason : '已重新定位当前目标，请核对页面上的高亮范围。',
  }
}

// Never apply a generated edit until both URL and target checks have passed.
export function inspectAdvice(
  before: Board,
  answer: ConfigResult,
  url: string,
  intent: string,
): Proposal | Outcome {
  const result = roundAdvice(before, answer)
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
    content: partial || !result.reason ? reason : result.reason,
    note: describe(proposal),
  }
}
