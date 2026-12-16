import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, Input } from 'antd'
import { ArrowUp, LoaderCircle, Sparkles } from 'lucide-react'
import type { ConfigInput, ConfigResult, Correction, TargetChoice } from '../contracts'
import { invoke, fault } from '../bridge'
import { Mode } from '../shared/components'
import { useStudio } from '../shared/hooks'
import { forAssistant, type Board } from './board'
import { inspectAdvice, reviewTargets, type Outcome, type Proposal } from './advice'
import { correctedSelection, previewFailure, selectionFailure } from './correction'
import { useVerification } from './verification'
import { ChoiceList } from './ChoiceList'

type Message = NonNullable<ConfigInput['history']>[number]
type Reply = Message & { note?: string; choices?: TargetChoice[] }

function report(id: string | undefined, { verdict, reason }: Pick<Outcome, 'verdict' | 'reason'>) {
  if (id) void invoke('ai.review', { id, verdict, reason }).catch(() => {})
}
const skipped = { verdict: 'skipped', reason: '页面已变化或用户已停止等待。' } as const

type Turn = { request: ConfigInput; traceId?: string; first?: ConfigResult }

export function useAssistant(
  board: Board,
  url: string,
  apply: (next: Board) => void,
  paused: boolean,
) {
  const [input, write] = useState('')
  const [messages, setMessages] = useState<Reply[]>([])
  const [thinking, setThinking] = useState(false)
  const [correcting, setCorrecting] = useState(false)
  const [failedBoard, setFailedBoard] = useState<Board>()
  const [lastIntent, remember] = useState('')
  const current = useRef<Turn>()
  const [proposal, suggest] = useState<Proposal>()
  const [pendingChoices, offer] = useState<{
    board: Board
    url: string
    choices: TargetChoice[]
    direct?: boolean
  }>()

  // Candidate and manual edits use the same preview. Adoption keeps the exact
  // target array and its evidence. Dropping it restores the original highlight.
  const verification = useVerification(proposal?.next.targets ?? board.targets, paused)

  function settle(outcome: Outcome) {
    const turn = current.current
    if (!turn) return
    current.current = undefined
    report(turn.traceId, outcome)
    setThinking(false)
    setCorrecting(false)
    suggest(undefined)
    const { content, note, accepted, choices } = outcome
    if (choices) offer({ board, url, choices, direct: outcome.directChoice })
    setMessages((old) => [...old, { role: 'assistant', content, note, choices }])
    if (outcome.failed) setFailedBoard(accepted ?? board)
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
    if (pendingChoices && (paused || pendingChoices.board !== board || pendingChoices.url !== url))
      offer(undefined)
    if (!current.current) return
    if (paused || current.current.request.url !== url || (proposal && proposal.before !== board))
      return cancel()
    if (!proposal) return
    const outcome = reviewTargets(proposal, verification)
    if (!outcome) return
    const turn = current.current
    const retry = previewFailure(proposal, verification.failedIndex)
    if (retry && !turn.first) {
      void retrySelection(turn, proposal.result, retry)
      return
    }
    settle(outcome)
  })

  async function send(choice?: TargetChoice) {
    if (choice && !pendingChoices?.choices.includes(choice)) return
    // A compound request may also replace targets or change the URL or mask.
    // Keep it in the conversation so those instructions aren't lost on click.
    const direct = choice && pendingChoices?.direct
    const intent = choice
      ? direct
        ? choice.label
        : '我选「' + choice.label + '」，请按刚才的要求处理。'
      : input.trim()
    if (!intent || current.current || paused) return
    const turn: Turn = {
      request: {
        intent,
        url,
        draft: forAssistant(board),
        history: messages.slice(-12).map(({ role, content, choices }) => ({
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
    setFailedBoard(undefined)
    remember(intent)
    setMessages((old) => [...old, { role: 'user', content: intent }])
    await analyze(turn, undefined, direct ? choice : undefined)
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
      const result = turn.first ? correctedSelection(turn.first, answer) : answer
      const review = inspectAdvice(board, result, url, turn.request.intent)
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
        failed: true,
      })
    }
  }
  return {
    messages,
    choices: pendingChoices?.choices,
    directChoice: pendingChoices?.direct,
    thinking,
    failed: failedBoard === board,
    intent: lastIntent,
    cancel,
    send,
    input,
    write,
    verification,
    checking: !!proposal,
    correcting,
  }
}

export function Conversation({
  chat,
  disabled,
  hasTargets,
}: {
  chat: ReturnType<typeof useAssistant>
  disabled: boolean
  hasTargets: boolean
}) {
  const { mode } = useStudio()
  const { messages, thinking, input, send } = chat
  const log = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages, thinking, chat.correcting])
  const offline = !mode || mode === 'off'
  const canSend = !thinking && !disabled && !offline && !!input.trim()
  const hint = chat.choices
    ? '直接回复，或进一步描述你想屏蔽的内容'
    : hasTargets
      ? '例如，所有视频播放页都屏蔽这个按钮'
      : '例如，屏蔽列表里所有「编辑」按钮'
  return (
    <section className="cap-conversation">
      <header className="line">
        <h3>
          <Sparkles size={16} /> AI 配置 <Mode value={mode} />
        </h3>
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
              : hasTargets
                ? '告诉我还要改什么。我会更新上方草稿，等你确认后再保存。'
                : '描述要屏蔽的内容和生效页面。我会在当前页面查找并高亮，供你检查。'}
          </p>
        )}
        {messages.map(({ role, content, note, choices }, i) => (
          <div key={i} className={'cap-' + role}>
            <p>{content}</p>
            {choices &&
              (choices === chat.choices && !disabled ? (
                <ChoiceList items={choices} choose={send} direct={chat.directChoice} />
              ) : (
                <small>{choices.map((c) => c.label).join(' / ')}</small>
              ))}
            {note && <strong>{note}</strong>}
          </div>
        ))}
        {thinking && (
          <div className="cap-thinking">
            <LoaderCircle className="spin" size={14} />
            {chat.checking
              ? '正在核对当前页面上的目标…'
              : chat.correcting
                ? '正在重新检查父级和周边区域，仅重试一次…'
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
