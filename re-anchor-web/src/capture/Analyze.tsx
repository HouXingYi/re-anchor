import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dequal } from 'dequal/lite'
import { Button, Input } from 'antd'
import { ArrowUp, LoaderCircle, MousePointer2, Sparkles } from 'lucide-react'
import type {
  ConfigInput,
  ConfigResult,
  Correction,
  PickedTarget,
  TargetChoice,
} from '../contracts'
import { invoke, fault } from '../bridge'
import { Mode } from '../shared/components'
import { useStudio } from '../shared/hooks'
import { modeOf } from '../shared/rules'
import { forAssistant, toTarget, type Board } from './board'
import { inspectAdvice, reviewTargets, roundAdvice, type Outcome, type Proposal } from './advice'
import { correctedSelection, previewFailure, selectionFailure } from './correction'
import { useVerification } from './verification'
import { ChoiceList } from './ChoiceList'

type Message = NonNullable<ConfigInput['history']>[number]
type Reply = Message & { note?: string; choices?: TargetChoice[]; pickedReference?: boolean }

function report(id: string | undefined, { verdict, reason }: Pick<Outcome, 'verdict' | 'reason'>) {
  if (id) void invoke('ai.review', { id, verdict, reason }).catch(() => {})
}
const skipped = { verdict: 'skipped', reason: '页面已变化或用户已停止等待。' } as const

type Turn = { before: Board; request: ConfigInput; traceId?: string; first?: ConfigResult }
type Clarification = {
  turn: Turn
  reply: Reply
  direct?: boolean
  canPickReference?: boolean
}

export function useAssistant(
  board: Board,
  url: string,
  apply: (next: Board) => void,
  paused: boolean,
  picking: boolean,
) {
  const [input, write] = useState('')
  const [messages, setMessages] = useState<Reply[]>([])
  const [thinking, setThinking] = useState(false)
  const [correcting, setCorrecting] = useState(false)
  const current = useRef<Turn>()
  const [proposal, suggest] = useState<Proposal>()
  const [followup, offer] = useState<Clarification>()
  const clarification =
    followup?.turn.before === board && followup.turn.request.url === url && !paused
      ? followup
      : undefined

  // Candidate and manual edits use the same preview. Adoption keeps the exact
  // target array and its evidence. Dropping it restores the original highlight.
  const verification = useVerification(
    proposal?.next.targets ?? board.targets,
    url,
    paused || picking,
  )

  function settle(outcome: Outcome) {
    const turn = current.current
    if (!turn) return
    current.current = undefined
    report(turn.traceId, outcome)
    setThinking(false)
    setCorrecting(false)
    suggest(undefined)
    const { content, note, accepted, choices } = outcome
    const reply: Reply = { role: 'assistant', content, note, choices }
    if (choices || outcome.canPickReference)
      offer({
        turn,
        reply,
        direct: outcome.directChoice,
        canPickReference: outcome.canPickReference,
      })
    setMessages((old) => [...old, reply])
    if (outcome.verdict === 'rejected') write((value) => value || turn.request.intent)
    if (accepted) apply(accepted)
  }

  function cancel() {
    settle({ ...skipped, content: '已停止分析，保留原配置。' })
  }
  useLayoutEffect(
    () => () => {
      report(current.current?.traceId, skipped)
      current.current = undefined
    },
    [],
  )
  useLayoutEffect(() => {
    if (followup && !clarification) offer(undefined)
    const turn = current.current
    if (!turn) return
    if (paused || turn.request.url !== url || turn.before !== board) return cancel()
    if (!proposal) return
    const outcome = reviewTargets(proposal, verification)
    if (!outcome) return
    const retry = previewFailure(proposal, verification.failedIndex)
    if (retry && !turn.first) {
      void retrySelection(turn, proposal.result, retry)
      return
    }
    settle(outcome)
  })

  async function send(choice?: TargetChoice) {
    if (choice && !clarification?.reply.choices?.includes(choice)) return
    // A compound request may also replace targets or change the URL or mask.
    // Keep it in the conversation so those instructions aren't lost on click.
    const direct = choice && clarification?.direct
    const intent = choice
      ? direct
        ? choice.label
        : '我选「' + choice.label + '」，请按刚才的要求处理。'
      : input.trim()
    if (!intent || current.current || paused || picking) return
    const selected = board.targets[board.active]
    const picked = selected?.pick.fingerprint
    const checked = verification.valid?.fingerprints[board.active]
    const verifiedLayerId =
      picked &&
      checked &&
      verification.valid?.reports[board.active]?.count === 1 &&
      dequal(
        { ...picked, mode: modeOf(picked), intent: '' },
        { ...checked, mode: modeOf(checked), intent: '' },
      )
        ? selected?.pick.layerId
        : undefined
    const turn: Turn = {
      before: board,
      request: {
        intent,
        url,
        singleTarget: true,
        selectedLayerId: selected?.pick.layerId,
        verifiedLayerId,
        selectedEvidenceId:
          selected && toTarget(selected).fingerprint.target.popup
            ? selected.pick.evidenceId
            : undefined,
        draft: forAssistant(board),
        reference: clarification?.turn.request.reference,
        history: messages
          .filter((reply) => !reply.pickedReference)
          .slice(-12)
          .map(({ role, content, choices }) => ({
            role,
            content: [content, ...(choices ?? []).map((c, i) => i + 1 + '、' + c.label)]
              .join('\n')
              .slice(0, 1000),
          })),
      },
    }
    current.current = turn
    offer(undefined)
    if (!choice) write('')
    setThinking(true)
    setMessages((old) => [...old, { role: 'user', content: intent }])
    await analyze(turn, undefined, direct ? choice : undefined)
  }

  function resumeWithReference(picked: PickedTarget) {
    if (!clarification?.canPickReference || current.current) return false
    const { layerId, evidenceId } = picked
    if (!layerId && !evidenceId) return false
    const turn: Turn = {
      before: clarification.turn.before,
      request: { ...clarification.turn.request, reference: { layerId, evidenceId } },
    }
    current.current = turn
    offer(undefined)
    setThinking(true)
    const label = picked.name?.trim() || picked.intent.trim() || '网页元素'
    setMessages((old) => [
      ...old,
      { role: 'user', content: '参考 · ' + label, pickedReference: true },
    ])
    void analyze(turn)
    return true
  }

  async function retrySelection(turn: Turn, first: ConfigResult, correction: Correction) {
    // Mark synchronously so repeated preview notifications cannot start a third request.
    turn.first = first
    report(turn.traceId, {
      verdict: 'rejected',
      reason:
        correction.reason === 'structure'
          ? '只选到了区域内的多个独立控件，重新检查整个区域。'
          : '首次定位未通过本地检查，重新读取当前页面并核对一次。',
    })
    turn.traceId = undefined
    suggest(undefined)
    setCorrecting(true)
    await analyze(turn, correction)
  }

  async function analyze(turn: Turn, correction?: Correction, choice?: TargetChoice) {
    try {
      // An explicit click refers to this exact node. Don't let another inference
      // substitute a nearby match or rewrite other draft fields.
      const answer: ConfigResult = choice
        ? {
            ...(await invoke<Pick<ConfigResult, 'picks' | 'unresolved' | 'issues'>>(
              'capture.choose',
              { ...choice, url },
            )),
            source: 'choice',
            status: 'found',
            action: 'append',
            reason: '已选中「' + choice.label + '」，请核对高亮范围。',
          }
        : await invoke<ConfigResult>('capture.assist', { ...turn.request, correction })
      if (current.current !== turn) return report(answer.traceId, skipped)
      turn.traceId = answer.traceId
      const scoped = roundAdvice(turn.before, answer)
      const result = turn.first ? correctedSelection(turn.first, scoped) : scoped
      const review = inspectAdvice(turn.before, result, turn.request.url, turn.request.intent)
      const retry = 'next' in review ? selectionFailure(result) : review.correction
      if (retry && !turn.first) {
        await retrySelection(turn, result, retry)
        return
      }
      if ('next' in review) suggest(review)
      else settle(review)
    } catch (error) {
      if (current.current !== turn) return
      settle({
        verdict: 'rejected',
        reason: '无法验证本次建议。',
        content: fault(error) + ' 可以重新发送，或直接点选。',
      })
    }
  }
  return {
    messages,
    clarification: clarification?.reply,
    canPickReference: clarification?.canPickReference,
    directChoice: clarification?.direct,
    resumeWithReference,
    thinking,
    cancel,
    send,
    input,
    write,
    verification,
    checking: !!proposal,
    correcting,
    usingReference: !!current.current?.request.reference,
  }
}

export function Conversation({
  chat,
  disabled,
  targetName,
  pickingReference,
  onReference,
}: {
  chat: ReturnType<typeof useAssistant>
  disabled: boolean
  targetName?: string
  pickingReference: boolean
  onReference: () => void
}) {
  const { mode } = useStudio()
  const { messages, thinking, input, send } = chat
  const log = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages, thinking, chat.correcting, pickingReference])
  const offline = !mode || mode === 'off'
  const canSend = !thinking && !disabled && !offline && !!input.trim()
  const hint = chat.clarification
    ? '直接回复，或进一步描述你想屏蔽的内容'
    : targetName
      ? '例如，所有视频播放页都屏蔽这个按钮'
      : '例如，屏蔽列表里所有「编辑」按钮'
  return (
    <section className="cap-conversation">
      <header className="line">
        <h3>
          <Sparkles size={16} /> AI 配置 <Mode value={mode} />
        </h3>
        {targetName && !thinking && (
          <small className="cap-conversation-target" title={targetName}>
            当前目标 · {targetName}
          </small>
        )}
        {thinking && (
          <button className="link" data-testid="cancel-ai" onClick={chat.cancel}>
            停止分析
          </button>
        )}
      </header>
      <div className="cap-messages" ref={log} role="log">
        {!messages.length && (
          <p className="muted">
            {offline
              ? 'AI 暂不可用，可以直接点选并手动配置。'
              : targetName
                ? '告诉我怎么调整当前目标。'
                : '描述这一轮要屏蔽的目标。我会在当前页面查找并高亮，供你检查。'}
          </p>
        )}
        {messages.map((reply, i) => (
          <div key={i} className={reply.pickedReference ? 'cap-reference' : 'cap-' + reply.role}>
            <p>{reply.content}</p>
            {reply.choices &&
              (reply === chat.clarification && !disabled && !offline ? (
                <ChoiceList items={reply.choices} choose={send} direct={chat.directChoice} />
              ) : (
                <small>{reply.choices.map((c) => c.label).join(' / ')}</small>
              ))}
            {reply === chat.clarification && chat.canPickReference && !offline && (
              <div className="cap-reference-actions">
                <Button
                  size="small"
                  type="default"
                  icon={<MousePointer2 size={14} />}
                  data-testid="pick-reference"
                  aria-pressed={pickingReference}
                  disabled={disabled && !pickingReference}
                  onClick={onReference}
                >
                  {pickingReference ? '取消点选参考' : '点选参考'}
                </Button>
                {pickingReference && <small>点击左侧网页中能说明范围的元素。Esc 取消。</small>}
              </div>
            )}
            {reply.note && <strong>{reply.note}</strong>}
          </div>
        ))}
        {thinking && (
          <div className="cap-thinking">
            <LoaderCircle className="spin" size={14} />
            {chat.checking
              ? '正在核对当前页面上的目标…'
              : chat.correcting
                ? '正在重新检查父级和周边区域，仅重试一次…'
                : chat.usingReference
                  ? '正在结合点选参考核对刚才的请求…'
                  : '正在结合页面和当前配置分析…'}
          </div>
        )}
      </div>
      <div className="cap-compose">
        <Input.TextArea
          data-testid="intent"
          aria-label="告诉 AI 怎么屏蔽"
          variant="borderless"
          placeholder={hint}
          rows={2}
          maxLength={4096}
          value={input}
          onChange={(e) => chat.write(e.target.value)}
          onPressEnter={(e) => {
            if (e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
            e.preventDefault()
            if (canSend) void send()
          }}
        />
        <Button
          type="primary"
          shape="circle"
          data-testid="ask-ai"
          aria-label="发送给 AI"
          icon={<ArrowUp size={17} />}
          disabled={!canSend}
          onClick={() => void send()}
        />
      </div>
      {!offline && (
        <small>
          {mode === 'fixture' ? '本地示例仅用于测试' : '发送时会附上页面截图和结构'} · Enter 发送
        </small>
      )}
    </section>
  )
}
