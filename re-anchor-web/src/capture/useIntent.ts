import { useState, useRef, useEffect } from 'react'

import { ask } from '../agentJobs'
import type {
  Scope,
  Fingerprint,
  Candidate,
  PickedTarget,
  Evidence,
  Task,
  AIResult,
} from '../contracts'
import { useStudio } from '../shared/hooks'
import { fault, invoke } from '../bridge'

import { localCandidates, candidatePlan } from './candidates'
import { availableScopes, describeCandidates, describeTarget, textForScope } from './intent'

export interface Draft {
  options: Candidate[]
  selected: number
  css: string
}

function choose(options: Candidate[], selected = 0): Draft {
  return { options, selected, css: options[selected].fingerprint.target.css[0] }
}

function draftFingerprint(draft?: Draft) {
  if (!draft) return undefined
  const { fingerprint } = draft.options[draft.selected]
  return { ...fingerprint, target: { ...fingerprint.target, css: [draft.css.trim()] } }
}

export function useIntent(pick: PickedTarget, editing?: Task) {
  const { workspace } = useStudio()
  const scopes = availableScopes(pick)
  const [intent, setIntent] = useState(pick.intent)
  const [scope, setScope] = useState<Scope | undefined>(scopes.length === 1 ? scopes[0] : undefined)
  const [feedback, setFeedback] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [original, setOriginal] = useState(editing ? pick.intent : '')
  const [suggestion, setSuggestion] = useState<AIResult>()
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState<Draft | undefined>(() =>
    editing ? choose(localCandidates(pick)) : undefined,
  )
  const [custom, setCustom] = useState<Fingerprint>()
  const [thinking, setThinking] = useState(false)
  const agent = useRef<AbortController>()
  const fingerprint = draftFingerprint(draft)

  function stopAgent() {
    agent.current?.abort()
    setThinking(false)
  }
  // A late response must never overwrite newer text, a new candidate or another workspace.
  async function analyze(
    operation: 'suggestIntent' | 'compileIntent',
    context: unknown,
  ): Promise<AIResult | undefined> {
    stopAgent()
    const controller = new AbortController()
    agent.current = controller
    const { signal } = controller
    setThinking(true)
    setNotice('')
    try {
      const result = await ask(operation, context, { signal, prior: suggestion })
      if (signal.aborted) return
      setSuggestion(result)
      return result
    } catch (error) {
      if (signal.aborted) return
      setNotice(
        operation === 'compileIntent'
          ? 'AI 不可用，改用本地提取的候选。你可以继续编辑 CSS。'
          : '建议暂不可用，可直接选择范围并编辑意图。' + fault(error),
      )
      // An empty answer allows the operator to select a local strategy after a failed job.
      return {}
    } finally {
      if (!signal.aborted) setThinking(false)
    }
  }
  async function clarify() {
    const result = await analyze('suggestIntent', describeTarget(pick, intent, scope, feedback))
    if (result?.intent && !intent) setIntent(result.intent)
  }
  useEffect(() => {
    if (!editing) void analyze('suggestIntent', describeTarget(pick, pick.intent, undefined, ''))
    return () => agent.current?.abort()
  }, [])
  useEffect(() => {
    if (workspace !== 'browse') stopAgent()
  }, [workspace])

  function adjust(text: string, chosen?: Scope) {
    stopAgent()
    setNotice('')
    if (draft?.css.trim()) setCustom(fingerprint)
    setDraft(undefined)
    setIntent(text)
    setScope(chosen)
    void invoke('matcher.clear').catch(() => {})
  }
  async function compile(report?: Evidence) {
    if (!intent.trim() || !scope) return
    if (!original) setOriginal(intent.trim())
    const pool = localCandidates(pick, draft?.css.trim() ? fingerprint : custom)
    const note = feedback.trim()
    const response = await analyze(
      'compileIntent',
      describeCandidates(pool, intent, scope, note, report),
    )
    if (!response) return
    if (response.question && response.job && !response.candidates?.length) {
      setNotice(response.question)
      return
    }
    if (response.kind && !response.candidates?.length)
      setNotice('AI 没有推荐方案。以下仅为本地线索，请逐项核对。')
    const options = candidatePlan(pool, scope, intent, response)
    if (!options.length) return setNotice('当前证据不支持这个范围，请重新点选。')
    if (note) setHistory((previous) => [...previous, note])
    setFeedback('')
    setDraft(choose(options))
  }
  function selectCandidate(index: number) {
    stopAgent()
    if (draft) setDraft(choose(draft.options, index))
  }
  function updateCss(css: string) {
    stopAgent()
    if (draft) setDraft({ ...draft, css })
  }
  function selectScope(next: Scope) {
    adjust(textForScope(pick, intent, next), next)
  }
  return {
    intent,
    scope,
    scopes,
    feedback,
    setFeedback,
    history,
    original,
    suggestion,
    notice,
    thinking,
    draft,
    fingerprint,
    stopAgent,
    clarify,
    compile,
    adjust,
    selectCandidate,
    selectScope,
    updateCss,
  }
}

export type IntentEditorState = ReturnType<typeof useIntent>
