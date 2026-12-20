/**
 * 本文件职责：实现 CSS-First 采集面板的 AI 对话编排 Hook（useAssistant）与交互区组件（Conversation）。
 *
 * 极简主链路（单轮直出、零暗箱重试）：
 * 1. 用户输入自然语言（支持纯对话，或围绕刚点选的元素/CSS 选择器自由改写为单个或多个目标）；
 * 2. 调用桌面端 `selector.assist`：携带精简 DOM 树、点选局部冻结 HTML（支持已收起的 hover 菜单）、
 *    当前 CSS 选择器与视口截图，请求大模型单轮直接生成/改写 `{ selector, textFilter }`；
 * 3. 收到结果后立刻把新选择器写入草稿画板并触发页面实时高亮，把真实 CSS 与此刻命中数直接呈现给用户；
 *    若命中 0 项（如 hover 浮层已收起），温和提示但不强行报错或盲目重试，用户可继续对话或手改 CSS。
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, Input } from 'antd'
import { ArrowUp, LoaderCircle, Sparkles } from 'lucide-react'
import type {
  FP,
  PickedTarget,
  SelectorAssistInput,
  SelectorAssistResult,
  TextFilter,
} from '../../../lib/contracts'
import { fault } from '../../../lib/bridge'
import { Mode } from '../../../shared/components/Primitives'
import { useStudio } from '../../../shared/hooks/useStudio'
import { testPattern } from '../../../shared/utils/rules'
import { changeEntry, pickedEntry, toTarget, type Board } from '../model/board'
import { useVerification } from '../services/verification'
import { tabInvoke } from '../services/scope'

/** 发送给后端的标准化对话历史条目。 */
type Message = { role: 'user' | 'assistant'; content: string }

/** 前端对话气泡展示结构（透明展示 AI 生成的 CSS 选择器、文本过滤与此刻命中摘要）。 */
type Reply = Message & {
  selector?: string
  textFilter?: TextFilter | null
  note?: string
}

/** 单轮在途 AI 请求凭证，用于防止切页或取消后脏回写。 */
type Turn = { before: Board; url: string; intent: string; activation?: number; traceId?: string }

/** 格式化文本内容过滤的可读标签。 */
function formatFilter(filter: TextFilter) {
  const op = filter.op === 'equals' ? '等于' : filter.op === 'notContains' ? '排除' : '包含'
  return `文本${op}「${filter.value}」`
}

/**
 * 将单轮 `SelectorAssistResult` 合并写入当前采集画板（新增或替换当前目标）。
 */
function applySelectorResult(board: Board, url: string, result: SelectorAssistResult): Board {
  const entry = board.targets[board.active]
  let route = board.route
  if (result.pattern?.trim() && testPattern(result.pattern.trim(), url).matches) {
    route = { ...route, pattern: result.pattern.trim() }
  }

  // 仅修改屏蔽样式、名称或网址范围，保持现有选择器不变
  if (result.status === 'update') {
    if (!entry) return { ...board, route }
    return changeEntry(
      { ...board, route },
      {
        ...(result.name && { name: result.name }),
        ...(result.mask && { mask: result.mask }),
      },
    )
  }

  // ready：生成或改写了 CSS 选择器 / 文本过滤
  const origin = URL.canParse(url) ? new URL(url).origin : ''
  const pathPrefix = URL.canParse(url) ? new URL(url).pathname : '/'
  const rule: FP = result.rule ?? {
    schemaVersion: 2,
    enginePolicy: 'css-v1',
    intent: result.name || entry?.name || '自定义目标',
    scope: entry?.pick.fingerprint.scope ?? { origin, pathPrefix, roots: [] },
    selector: result.selector!,
    ...(result.textFilter?.value?.trim() ? { textFilter: result.textFilter } : {}),
  }
  const pick: PickedTarget = {
    name: result.name || entry?.name || rule.intent,
    intent: result.name || entry?.name || rule.intent,
    fingerprint: rule,
    candidates: [
      {
        name: '当前 CSS 选择器',
        fingerprint: rule,
        count: result.liveCount,
      },
    ],
    // 保留上次点选的层级链与冻结局部 HTML，方便多轮连续微调（包括已收起的 hover 菜单）
    layers: entry?.pick.layers,
    layerId: entry?.pick.layerId,
    pickedContextHtml: entry?.pick.pickedContextHtml,
  }
  const nextEntry = pickedEntry(pick, entry)
  if (result.mask) nextEntry.mask = result.mask
  return { ...board, route, targets: [nextEntry], active: 0 }
}

/**
 * CSS-First AI 选择器助手 Hook。
 *
 * @param board 当前正式采集画板
 * @param url 当前网页网址
 * @param apply 写入画板历史栈的回调
 * @param paused 面板隐藏或页面加载中时为 true
 * @param picking 是否正在网页点选元素
 */
export function useAssistant(
  board: Board,
  url: string,
  apply: (next: Board) => void,
  paused: boolean,
  picking: boolean,
  suspended = false,
) {
  const { tabId, tabActivation } = useStudio()
  const [input, write] = useState('')
  const [messages, setMessages] = useState<Reply[]>([])
  const [thinking, setThinking] = useState(false)
  const current = useRef<Turn>()

  const verification = useVerification(
    board.targets,
    url,
    paused || picking,
    tabId,
    suspended && !picking,
    tabActivation,
  )

  function cancel() {
    const turn = current.current
    if (!turn) return
    current.current = undefined
    setThinking(false)
    write((value) => value || turn.intent)
    setMessages((old) => [...old, { role: 'assistant', content: '已停止分析，保留原配置。' }])
  }

  useLayoutEffect(
    () => () => {
      current.current = undefined
    },
    [],
  )

  // 切页或用户手动改动草稿时自动中止在途请求，防止旧结果覆盖新编辑
  useLayoutEffect(() => {
    const turn = current.current
    if (!turn) return
    if (paused || turn.url !== url || turn.before !== board || turn.activation !== tabActivation)
      cancel()
  })

  /** 发起单轮 AI CSS 选择器生成或改写请求（无暗箱重试）。 */
  async function send() {
    const intent = input.trim()
    if (!intent || current.current || paused || picking) return
    const entry = board.targets[board.active]
    const compiled = entry ? toTarget(entry).fingerprint : undefined
    const currentSelector =
      entry?.fields.css.trim() ||
      (compiled?.schemaVersion === 2 ? compiled.selector : compiled?.target?.css?.[0])
    const currentTextFilter =
      entry?.fields.textFilter ?? (compiled?.schemaVersion === 2 ? compiled.textFilter : undefined)

    const request: SelectorAssistInput = {
      intent,
      url,
      ...(currentSelector && { currentSelector }),
      ...(currentTextFilter?.value?.trim() && { currentTextFilter }),
      ...(entry?.name && { currentName: entry.name }),
      ...(entry?.mask && { currentMask: entry.mask }),
      ...(board.route.pattern && { currentPattern: board.route.pattern }),
      ...(entry?.pick.layerId && { selectedLayerId: entry.pick.layerId }),
      ...(entry?.pick.pickedContextHtml && { pickedContextHtml: entry.pick.pickedContextHtml }),
      history: messages.slice(-12).map(({ role, content, selector }) => ({
        role,
        content: (selector ? `${content}\nCSS: ${selector}` : content).slice(0, 1000),
      })),
    }

    const turn: Turn = { before: board, url, intent, activation: tabActivation }
    current.current = turn
    write('')
    setThinking(true)
    setMessages((old) => [...old, { role: 'user', content: intent }])

    try {
      const result = await tabInvoke<SelectorAssistResult>(
        tabId,
        'selector.assist',
        request,
        tabActivation,
      )
      if (current.current !== turn) return
      current.current = undefined
      setThinking(false)

      if (result.status === 'clarify') {
        setMessages((old) => [
          ...old,
          {
            role: 'assistant',
            content: [result.reason, result.question].filter(Boolean).join('\n') || '请补充描述。',
          },
        ])
        return
      }

      if (result.status === 'ready' && result.syntaxError) {
        write((prev) => prev || intent)
        setMessages((old) => [
          ...old,
          {
            role: 'assistant',
            content: 'AI 生成的 CSS 选择器语法无效，未修改草稿。',
            selector: result.selector,
            note: result.syntaxError,
          },
        ])
        return
      }

      if (result.pattern?.trim() && !testPattern(result.pattern.trim(), url).matches) {
        setMessages((old) => [
          ...old,
          {
            role: 'assistant',
            content: 'AI 给出的网址正则未匹配当前页面，未修改网址范围。',
          },
        ])
        return
      }

      const nextBoard = applySelectorResult(board, url, result)
      const note =
        result.status === 'ready'
          ? result.liveCount && result.liveCount > 0
            ? `当前页已命中 ${result.liveCount} 项，已在左侧高亮。`
            : '当前页暂未命中（若是悬停/展开浮层，请移回展开确认，或继续告诉我怎么调整）。'
          : undefined

      setMessages((old) => [
        ...old,
        {
          role: 'assistant',
          content: result.reason,
          selector: result.selector,
          textFilter: result.textFilter,
          note,
        },
      ])
      apply(nextBoard)
    } catch (error) {
      if (current.current !== turn) return
      current.current = undefined
      setThinking(false)
      write((prev) => prev || intent)
      setMessages((old) => [
        ...old,
        {
          role: 'assistant',
          content: fault(error) + ' 可以重新发送，或直接在左侧点选目标。',
        },
      ])
    }
  }

  return {
    messages,
    canPickReference: false,
    resumeWithReference: (_picked: PickedTarget) => false,
    thinking,
    cancel,
    send,
    input,
    write,
    verification,
  }
}

/**
 * AI 选择器对话区组件：直接展示自然语言对话、生成的 CSS 选择器与可选文本过滤条件。
 */
export function Conversation({
  chat,
  disabled,
  targetName,
}: {
  chat: ReturnType<typeof useAssistant>
  disabled: boolean
  targetName?: string
  pickingReference?: boolean
  onReference?: () => void
}) {
  const { mode } = useStudio()
  const { messages, thinking, input, send } = chat
  const log = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages, thinking])

  const offline = !mode || mode === 'off'
  const canSend = !thinking && !disabled && !offline && !!input.trim()
  const hint = targetName
    ? '告诉 AI 怎么改写选择器，例如：屏蔽所有同类卡片 / 只屏蔽前 5 个 / 只屏蔽带广告的'
    : '描述要屏蔽的元素（也可先在左侧点选作为参考），例如：屏蔽顶部包含大标题的介绍区'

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
              ? 'AI 暂不可用，可直接在左侧点选目标。'
              : targetName
                ? '已选中当前元素。你可以直接让我改写 CSS 选择器（多选、扩层、排除、按文字筛选等）。'
                : '直接描述要屏蔽的目标，或先在左侧点选一个元素作为参考，我会生成对应的 CSS 选择器并高亮。'}
          </p>
        )}
        {messages.map((reply, i) => (
          <div key={i} className={'cap-' + reply.role}>
            <p>{reply.content}</p>
            {reply.selector && (
              <code
                style={{
                  display: 'block',
                  marginTop: 6,
                  padding: '4px 8px',
                  borderRadius: 6,
                  background: 'rgba(15, 23, 42, 0.06)',
                  fontSize: 12,
                  wordBreak: 'break-all',
                }}
              >
                {reply.selector}
                {reply.textFilter?.value ? `  [${formatFilter(reply.textFilter)}]` : ''}
              </code>
            )}
            {reply.note && <strong>{reply.note}</strong>}
          </div>
        ))}
        {thinking && (
          <div className="cap-thinking">
            <LoaderCircle className="spin" size={14} />
            正在结合页面 DOM 结构与截图生成 CSS 选择器…
          </div>
        )}
      </div>
      <div className="cap-compose">
        <Input.TextArea
          data-testid="intent"
          aria-label="告诉 AI 怎么生成或修改 CSS 选择器"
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
          {mode === 'fixture' ? '本地模拟仅用于测试' : '发送时会附上清洗后的 DOM 结构与视口截图'} ·
          Enter 发送
        </small>
      )}
    </section>
  )
}
