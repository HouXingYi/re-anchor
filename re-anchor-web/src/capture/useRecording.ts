import { useState, useEffect, useReducer } from 'react'

import type { Step, PickedTarget, Evidence, Task } from '../contracts'
import { useAction, useStudio, useWire } from '../shared/hooks'
import { invoke } from '../bridge'

import { initialRecording, recordingReducer } from './recording'

export function useRecording(pageUrl: string, stopBlocking: () => Promise<void>) {
  const { workspace, env } = useStudio()
  const [state, dispatch] = useReducer(recordingReducer, initialRecording)
  const recording = state.phase === 'record' || state.phase === 'pick'
  const picking = state.phase === 'pick'
  useWire<Step>('capture.step', (step) => dispatch({ type: 'step', step }))
  useWire('capture.cancelled', () => dispatch({ type: 'cancelPick' }))
  useWire<{ reason: string }>('capture.error', ({ reason }) =>
    dispatch({ type: 'warning', reason }),
  )
  useWire<PickedTarget>('capture.picked', (target) => {
    if (workspace === 'browse') dispatch({ type: 'picked', target })
  })
  function reset() {
    dispatch({ type: 'reset' })
  }
  async function toggleRecording() {
    if (recording) {
      await invoke('capture.stop')
      reset()
      return
    }
    await stopBlocking()
    await invoke('capture.start', { envId: env.id })
    dispatch({ type: 'start', url: pageUrl })
  }
  async function togglePick() {
    await invoke(picking ? 'capture.cancel' : 'capture.pick')
    dispatch({ type: 'togglePick' })
  }
  function revise(task: Task) {
    dispatch({ type: 'revise', task })
  }
  return { state, recording, picking, toggleRecording, togglePick, revise, reset }
}

export function useBlocking() {
  const { workspace, task } = useStudio()
  const { message } = useAction()
  const [enabled, setEnabled] = useState(false)
  const [report, setReport] = useState<Evidence>()
  useWire<Evidence>('matcher.changed', setReport)
  useWire('matcher.blocked', () => {
    void message.info('已拦截目标操作')
  })
  useEffect(() => {
    if (workspace !== 'browse') setEnabled(false)
  }, [workspace])
  useEffect(() => {
    if (!enabled) setReport(undefined)
  }, [enabled])
  useEffect(() => {
    if (!enabled) return
    void invoke('matcher.block', { fingerprint: task?.fingerprint, enabled: false }).catch(() => {})
    setEnabled(false)
  }, [task?.id, task?.activeRev])
  async function setBlocking(next: boolean) {
    if (next === enabled) return
    await invoke('matcher.block', { fingerprint: task?.fingerprint, enabled: next })
    setEnabled(next)
  }
  return { enabled, report, stop: () => setBlocking(false), toggle: () => setBlocking(!enabled) }
}
