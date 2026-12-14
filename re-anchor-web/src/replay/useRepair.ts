import { useEffect, useState } from 'react'
import { ask } from '../agentJobs'
import type { Candidate, Evidence, Run, AIResult } from '../contracts'
import { recheckEvidence } from '../capture/evidence'
import { useAction, useWire } from '../shared/hooks'
import { api, invoke } from '../bridge'

import {
  type repairTarget,
  repairOptions,
  proposedFingerprint,
  rankRepairs,
  repairContext,
} from './repair'
export type RepairTarget = NonNullable<ReturnType<typeof repairTarget>>

export function useRepair(run: Run, target: RepairTarget, refresh: () => void) {
  const { perform, pending } = useAction()
  const [reviewed, setReviewed] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [css, setCss] = useState('')
  const [suggestion, setSuggestion] = useState<AIResult>()
  const [proof, setProof] = useState<Evidence>()
  const [selected, setSelected] = useState(-1)
  const [pageCandidates, setPageCandidates] = useState<Candidate[]>([])
  useWire('matcher.stale', () => setProof(undefined))
  useEffect(
    () => () => {
      void invoke('matcher.clear').catch(() => {})
    },
    [],
  )

  const { fingerprint, positionKey } = target
  const options = repairOptions(fingerprint, pageCandidates, css)
  const next = proposedFingerprint(fingerprint, css, options[selected])
  const changed =
    css.trim().length > 0 && JSON.stringify(fingerprint.target) !== JSON.stringify(next.target)
  const ranked = rankRepairs(options, suggestion)
  function editSelector(value: string) {
    setProof(undefined)
    setCss(value)
    void invoke('matcher.clear').catch(() => {})
  }

  function selectCandidate(index: number) {
    setSelected(index)
    editSelector(options[index].css)
  }

  function toggleReview(checked: boolean) {
    setReviewed(checked)
    editSelector('')
    setSelected(-1)
    setSuggestion(undefined)
    setPageCandidates([])
    if (!checked) return
    void perform(async () => {
      const page = await invoke<{ candidates: Candidate[] }>('matcher.propose', {
        fingerprint,
      })
      setPageCandidates(page.candidates.slice(0, 3))
    })
  }
  async function analyze() {
    const context = repairContext(fingerprint, options, feedback, run.reasonCode)
    setSuggestion(await ask('repair', context, { runId: run.runId, prior: suggestion }))
  }
  async function preview() {
    setProof(await invoke<Evidence>('matcher.preview', { fingerprint: next }))
  }
  async function submit() {
    if (!reviewed || !changed || !proof || !(await recheckEvidence(next, proof))) {
      setProof(undefined)
      throw Error('页面已变化，请再次预览')
    }
    await api('/repairs', 'POST', {
      runId: run.runId,
      positionKey,
      fingerprint: next,
      reasonCode: run.reasonCode || 'MISMATCH',
      diff: {
        before: fingerprint.target.css,
        after: next.target.css,
        previousSignals: fingerprint.target.signals,
        nextSignals: next.target.signals,
      },
      objectExists: true,
      contextComplete: true,
      localRecoveryFailed: true,
    })
    refresh()
  }

  return {
    reviewed,
    toggleReview,
    pending,
    feedback,
    setFeedback,
    suggestion,
    ranked,
    selected,
    selectCandidate,
    editSelector,
    css,
    proof,
    changed,
    analyze: () => perform(analyze),
    preview: () => perform(preview),
    submit: () => perform(submit),
  }
}
