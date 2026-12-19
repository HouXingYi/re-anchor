/**
 * 本文件职责：实现采集面板的 AI 对话编排 Hook（useAssistant）与消息交互界面（Conversation），负责发送意图、澄清候选项/参考点选、先验预览校验、单次自动纠错及建议采纳/回滚。
 * 在界面/业务链路中的位置：位于 src/features/capture/components/，置于采集面板分栏上半区，与下方手动配置表单共享同一份不可变画板和实时核验管道。
 */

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
} from '../../../lib/contracts'
import { invoke, fault } from '../../../lib/bridge'
import { Mode } from '../../../shared/components/Primitives'
import { useStudio } from '../../../shared/hooks/useStudio'
import { modeOf } from '../../../shared/utils/rules'
import { forAssistant, changeEntry, toTarget, type Board } from '../model/board'
import { requiresCandidateChoice } from '../model/plan'
import {
  inspectAdvice,
  reviewTargets,
  roundAdvice,
  type Outcome,
  type Proposal,
} from '../model/advice'
import { correctedSelection, previewFailure, selectionFailure } from '../model/correction'
import { useVerification } from '../services/verification'
import { ChoiceList } from './ChoiceList'

/** 发送给后端的标准化对话历史条目。 */
type Message = NonNullable<ConfigInput['history']>[number]

/** L2 算法结构消歧提供的已核验本地候选按钮描述。 */
type LocalChoice = { index: number; label: string; detail?: string }

/** 前端消息气泡展示结构，扩展了改动摘要 note、AI 澄清选项、L2 本地候选选项及「参考元素」气泡标记。 */
type Reply = Message & {
  note?: string
  choices?: TargetChoice[]
  localChoices?: LocalChoice[]
  pickedReference?: boolean
}

/** 向桌面宿主回传本次 AI 建议的本地验收结论（accepted / rejected / skipped），供追踪审计。 */
function report(id: string | undefined, { verdict, reason }: Pick<Outcome, 'verdict' | 'reason'>) {
  if (id) void invoke('ai.review', { id, verdict, reason }).catch(() => {})
}
const skipped = { verdict: 'skipped', reason: '页面已变化或用户已停止等待。' } as const

/** 单轮在途 AI 分析事务上下文，持有出发前画板快照、原始请求、traceId、首次失败基准及是否属于 L3 自动接管。 */
type Turn = {
  before: Board
  request: ConfigInput
  traceId?: string
  first?: ConfigResult
  auto?: boolean
}

/** 待用户进一步澄清或点选网页参考元素的上下文状态。 */
type Clarification = {
  turn: Turn
  reply: Reply
  direct?: boolean
  canPickReference?: boolean
}

/** L2 算法本地消歧上下文状态（仅在对应画板尚未被用户修改前有效）。 */
type LocalTriage = { board: Board; reply: Reply }

/** L3 自动接管时发往大模型的标准澄清提示（不会显示为用户气泡）。 */
const AUTO_CLARIFY_INTENT =
  '用户刚点选了当前 selection 区域，但当前结构无法直接唯一确定。请结合截图简短说明用户点中了什么，并向用户确认想按哪种方式屏蔽。'

/**
 * AI 配置助手状态机 Hook，统筹自然语言配置、候选点选、自动单次纠错与本地预览验证闭环。
 *
 * 核心工作流（先验证、再落稿）：
 * 1. 用户发送意图（或点击澄清选项 / 点选网页参考元素）后创建在途事务 `Turn` 并调用 `capture.assist` / `capture.choose`；
 * 2. 收到结果后先经 `inspectAdvice` 做静态安全检查；若通过则暂存为临时 `proposal`，暂不改写正式草稿；
 * 3. `useVerification` 自动将 `proposal.next.targets` 送往扩展做真实页面高亮验证；
 * 4. 在 `useLayoutEffect` 中监听验证完成：若验证通过，通过 `settle` 原子采纳并调用 `apply(accepted)` 写入画板；
 *    若验证失败且属于可修复的首次定位失误，自动发起唯一一次纠错重试（`retrySelection`）；
 *    若期间页面跳转、用户手动改动草稿或点击「停止分析」，立即丢弃 `proposal`（高亮自动回滚为原画板）并上报 skipped。
 *
 * @param board 当前正式采集画板
 * @param url 当前网页网址
 * @param apply 采纳 AI 建议写入画板历史栈的回调
 * @param paused 面板隐藏或页面加载中时为 true，会中止在途分析并暂停预览
 * @param picking 是否正在网页点选目标或参考元素
 */
export function useAssistant(
  board: Board,
  url: string,
  apply: (next: Board) => void,
  paused: boolean,
  picking: boolean,
) {
  const { mode } = useStudio()
  const [input, write] = useState('')
  const [messages, setMessages] = useState<Reply[]>([])
  const [thinking, setThinking] = useState(false)
  const [correcting, setCorrecting] = useState(false)
  const [autoClarifying, setAutoClarifying] = useState(false)
  const [focusTick, bumpFocus] = useState(0)
  // 用 ref 指向当前在途分析事务，作为跨异步回调与卸载清理的唯一竞态凭证
  const current = useRef<Turn>()
  const [proposal, suggest] = useState<Proposal>()
  const [followup, offer] = useState<Clarification>()
  const [triage, setTriage] = useState<LocalTriage>()
  // 只有画板、网址均未漂移且未暂停时，上一次的澄清选项/参考点选入口才保持有效
  const clarification =
    followup?.turn.before === board && followup.turn.request.url === url && !paused
      ? followup
      : undefined
  // 仅当当前画板仍停留在产生 L2 选项的同一快照且尚未确认范围时，本地快捷选项才保持可点击
  const activeEntry = board.targets[board.active]
  const localTriage =
    triage &&
    triage.board === board &&
    activeEntry &&
    requiresCandidateChoice(activeEntry.fields) &&
    !paused
      ? triage
      : undefined

  // 临时 AI 提案与正式手动草稿共用同一个实时验证通道：
  // 提案验证通过后无缝采纳同一批目标与证据；若提案被拒或取消，清除 proposal 即自动恢复原草稿高亮
  const verification = useVerification(
    proposal?.next.targets ?? board.targets,
    url,
    paused || picking,
  )

  /** 终结当前 AI 分析回合：上报审计结果、重置加载态、追加助手气泡，并在采纳时落稿或拒绝时回填用户输入。 */
  function settle(outcome: Outcome) {
    const turn = current.current
    if (!turn) return
    current.current = undefined
    report(turn.traceId, outcome)
    setThinking(false)
    setCorrecting(false)
    setAutoClarifying(false)
    suggest(undefined)
    const { content, accepted, choices } = outcome
    const note = turn.auto && outcome.note === '草稿保持不变。' ? undefined : outcome.note
    const reply: Reply = { role: 'assistant', content, note, choices }
    if (choices || outcome.canPickReference)
      offer({
        turn,
        reply,
        direct: outcome.directChoice,
        canPickReference: outcome.canPickReference,
      })
    setMessages((old) => [...old, reply])
    // 建议被拒绝时回填用户真实意图至输入框（L3 自动澄清失败时不回填内部系统提示）
    if (outcome.verdict === 'rejected' && !turn.auto) write((value) => value || turn.request.intent)
    if (turn.auto) bumpFocus((n) => n + 1)
    if (accepted) apply(accepted)
  }

  /** 静默中止在途自动澄清回合（供用户抢答打字或重新点选时无缝接管，不产生干扰提示）。 */
  function abortSilent() {
    const turn = current.current
    if (!turn) return
    current.current = undefined
    report(turn.traceId, skipped)
    setThinking(false)
    setCorrecting(false)
    setAutoClarifying(false)
    suggest(undefined)
  }

  /** 用户主动停止等待或上下文变化时取消在途分析并保持原草稿不变。 */
  function cancel() {
    if (current.current?.auto) return abortSilent()
    settle({ ...skipped, content: '已停止分析，保留原配置。' })
  }

  // 组件卸载时上报未完结事务为 skipped 并清空在途句柄，防止卸载后状态更新
  useLayoutEffect(
    () => () => {
      report(current.current?.traceId, skipped)
      current.current = undefined
    },
    [],
  )

  // 每次渲染后同步检查：失效旧澄清、中断因切页/手改失效的在途分析，或在临时提案完成页面验证后推进采纳/重试/拒绝
  useLayoutEffect(() => {
    if (followup && !clarification) offer(undefined)
    if (triage && !localTriage) setTriage(undefined)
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

  /**
   * 点选或切换层级后的三层分诊入口：
   * - L1（算法唯一确定）：保持安静，不打扰用户；
   * - L2（存在简单结构歧义且算法已核验出候选集）：0ms 在顶部对话区弹出快捷选项卡片并聚焦输入框；
   * - L3（算法无法产出有效候选）：AI 在线时自动发起可随时打断的多模态澄清请求；离线时平滑降级为本地指引。
   */
  function triagePick(nextBoard: Board) {
    const entry = nextBoard.targets[nextBoard.active]
    if (current.current?.auto) abortSilent()
    setTriage(undefined)
    offer(undefined)
    if (!entry || !requiresCandidateChoice(entry.fields)) return

    // L2：算法已产出经核验的封闭候选集合，直接 0ms 呈现快捷选项，同时允许用户打字无缝升级至 L3
    if (entry.pick.candidates.length > 0) {
      const info = entry.pick.clarification
      const intro =
        info?.siblingIndex && info?.siblingCount
          ? '你点中了这类卡片中的第 ' +
            info.siblingIndex +
            ' 张（共 ' +
            info.siblingCount +
            ' 张）' +
            (info.label ? '「' + info.label + '」' : '') +
            '。请选择定位方式，或在下方直接描述更细的规则：'
          : entry.pick.summary ||
            '当前点选存在多种定位方式，请选择一种，或在下方直接告诉我你的要求：'
      const localChoices: LocalChoice[] = entry.pick.candidates.map((c, index) => ({
        index,
        label: c.name,
        detail: c.explanation,
      }))
      const reply: Reply = { role: 'assistant', content: intro, localChoices }
      setMessages((old) => [...old, reply])
      setTriage({ board: nextBoard, reply })
      bumpFocus((n) => n + 1)
      return
    }

    // L3：算法无法生成任何已核验候选 -> 在线时由真 AI 自动看图接管反问，离线时平滑降级
    if (!mode || mode === 'off') {
      setMessages((old) => [
        ...old,
        {
          role: 'assistant',
          content:
            '点选的区域存在多个同结构容器，且当前未开启 AI。你可以切换下方「选择层级」缩小到内部链接或按钮，或在高级配置中填写定位 CSS。',
        },
      ])
      return
    }
    if (current.current || paused) return
    const turn: Turn = {
      before: nextBoard,
      auto: true,
      request: {
        intent: AUTO_CLARIFY_INTENT,
        url,
        singleTarget: true,
        selectedLayerId: entry.pick.layerId,
        draft: forAssistant(nextBoard),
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
    setThinking(true)
    setAutoClarifying(true)
    bumpFocus((n) => n + 1)
    void analyze(turn)
  }

  /** L2 快捷选项点击：0ms 直接采纳扩展已核验的候选指纹并清除待确认状态，随后仍可继续跟 AI 微调。 */
  function chooseLocal(index: number) {
    if (!localTriage || paused || picking) return
    const entry = board.targets[board.active]
    const chosen = entry?.pick.candidates[index]
    if (!entry || !chosen) return
    const fp = chosen.fingerprint
    setTriage(undefined)
    setMessages((old) => [
      ...old,
      {
        role: 'assistant',
        content: '已切换为「' + chosen.name + '」，请核对左侧页面高亮范围。',
        note: chosen.explanation,
      },
    ])
    apply(
      changeEntry(board, {
        name: chosen.name.slice(0, 160),
        fields: {
          ...entry.fields,
          index,
          css: fp.target.css[0],
          unconfirmedCss: undefined,
          mode: modeOf(fp),
          position: fp.position ?? entry.fields.position,
          condition: fp.condition ?? entry.fields.condition,
        },
      }),
    )
  }

  /**
   * 发起一轮新的 AI 配置分析（支持自由输入意图，或点击 AI 澄清候选项）。
   * 若此时正处于 L3 自动接管分析中且用户直接打字抢答，立刻静默打断自动分析并优先执行用户指令。
   *
   * @param choice 可选的用户点击的澄清候选项
   */
  async function send(choice?: TargetChoice) {
    if (choice && !clarification?.reply.choices?.includes(choice)) return
    // 复合请求可能同时要求改网址或换屏蔽方式；非直选模式保留在多轮对话中，避免点击候选后丢失先前附加指令
    const direct = choice && clarification?.direct
    const intent = choice
      ? direct
        ? choice.label
        : '我选「' + choice.label + '」，请按刚才的要求处理。'
      : input.trim()
    if (!intent || paused || picking) return
    if (current.current) {
      if (current.current.auto && !choice) abortSilent()
      else return
    }
    setTriage(undefined)
    const selected = board.targets[board.active]
    const picked = selected?.pick.fingerprint
    const checked = verification.valid?.fingerprints[board.active]
    // 仅当当前激活目标仍唯一命中且指纹与点选初始指纹等价时，才向宿主提供 verifiedLayerId 辅助加速定位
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
        // 仅携带最近 12 条正式对话记录（过滤掉纯展示用的「参考 · ...」气泡），每条截断至 1000 字符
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

  /**
   * 携带用户在网页上新点选的「参考元素」重新执行上一轮待澄清的 AI 请求。
   *
   * @param picked 点选回调返回的参考元素信息
   * @returns 是否成功接续澄清回合
   */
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

  /** 对可修复的首次定位失败执行唯一一次自动纠错重试，同步写入 turn.first 防止触发第三次请求。 */
  async function retrySelection(turn: Turn, first: ConfigResult, correction: Correction) {
    // 同步标记首次结果，避免在异步间隙重复收到预览通知而触发第三次重试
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

  /** 调用桌面端 AI 配置接口（或直选节点接口），对返回结果执行本地审查、自动纠错分流或送入页面预览验证。 */
  async function analyze(turn: Turn, correction?: Correction, choice?: TargetChoice) {
    try {
      // 用户显式点击的直选候选项指向确切 DOM 节点：直接走 capture.choose，不让模型再次推理替换邻近元素或改动其他字段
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
      // 异步返回时若当前事务已被取消或替换，仅补报 skipped 审计，不碰 UI 状态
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
    localTriage: localTriage?.reply,
    canPickReference: clarification?.canPickReference,
    directChoice: clarification?.direct,
    resumeWithReference,
    triagePick,
    chooseLocal,
    thinking,
    autoClarifying,
    focusTick,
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

/**
 * AI 配置对话交互区组件。
 * 展示能力模式徽章、消息记录、澄清选项/点选参考按钮、思考阶段提示与支持中文输入法防误提交的输入框。
 *
 * @param props.chat useAssistant 返回的对话状态与操作集合
 * @param props.disabled 是否禁用发送与澄清交互（页面加载、保存或点选中）
 * @param props.targetName 当前正在编辑的目标名称（用于头部上下文提示）
 * @param props.pickingReference 当前是否正处于「点选参考元素」模式
 * @param props.onReference 开始或取消点选网页参考元素的回调
 */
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
  const inputRef = useRef<any>(null)
  // 每次新增消息、进入思考/纠错态或切换参考点选提示时自动滚至底部
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages, thinking, chat.correcting, pickingReference])
  // L2 弹出选项或 L3 自动澄清发起/完成后，自动聚焦输入框方便用户随时补充自然语言规则
  useEffect(() => {
    if (chat.focusTick > 0) inputRef.current?.focus?.()
  }, [chat.focusTick])
  const offline = !mode || mode === 'off'
  // L3 自动分析期间允许用户直接打字抢答并打断自动分析
  const canSend = (!thinking || chat.autoClarifying) && !disabled && !offline && !!input.trim()
  const hint =
    chat.localTriage || chat.clarification || chat.autoClarifying
      ? '直接回复想要的规则，例如：固定屏蔽第 3 个 / 屏蔽前 5 个 / 只屏蔽带广告的卡片'
      : targetName
        ? '例如，扩大到整张卡片 / 屏蔽这类所有卡片 / 所有视频页生效'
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
            {reply.localChoices &&
              (reply === chat.localTriage && !disabled ? (
                <div className="cap-choices" role="group" aria-label="选择定位方式">
                  {reply.localChoices.map((item, idx) => (
                    <button
                      type="button"
                      key={item.index}
                      data-testid={'local-choice-' + idx}
                      title={item.detail}
                      onClick={() => chat.chooseLocal(item.index)}
                    >
                      <span>{idx + 1}</span>
                      {item.label}
                    </button>
                  ))}
                  <small>点击立刻生效；也可以直接在下方打字交给 AI 处理更细的条件。</small>
                </div>
              ) : (
                <small>{reply.localChoices.map((c) => c.label).join(' / ')}</small>
              ))}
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
                : chat.autoClarifying
                  ? '正在结合截图分析你点选的区域，也可直接打字说明要求…'
                  : chat.usingReference
                    ? '正在结合点选参考核对刚才的请求…'
                    : '正在结合页面和当前配置分析…'}
          </div>
        )}
      </div>
      <div className="cap-compose">
        <Input.TextArea
          ref={inputRef}
          data-testid="intent"
          aria-label="告诉 AI 怎么屏蔽"
          variant="borderless"
          placeholder={hint}
          rows={2}
          maxLength={4096}
          value={input}
          onChange={(e) => chat.write(e.target.value)}
          onPressEnter={(e) => {
            // 放行 Shift+Enter 换行以及中文/日文输入法组字期间（isComposing / keyCode 229）的回车键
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
