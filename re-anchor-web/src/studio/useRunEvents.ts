import { useState, useRef, useEffect } from 'react'
import { App } from 'antd'

import type { Workspace, Environment, Task, Run } from '../contracts'
import { isActive, mergeStart } from '../replay/runState'
import { useWire } from '../shared/hooks'
import { api, fault } from '../bridge'

export interface PendingRun {
  name: string
  envId: string
  blockedReason?: string
}

export function usePendingRuns(
  env: Environment | undefined,
  workspace: Workspace,
  status?: string,
) {
  const [queue, setQueue] = useState<PendingRun[]>([])
  useEffect(() => {
    if (!env) return
    let mounted = true
    const poll = async () => {
      try {
        const pending = await api<typeof queue>('/pending-runs')
        if (mounted) setQueue(pending)
      } catch {
        /* IPC connection health is shown when a command fails. */
      }
    }
    void poll()
    const timer = window.setInterval(poll, 15000)
    return () => {
      mounted = false
      clearInterval(timer)
    }
  }, [env, workspace, status])

  return queue
}

export function useRunEvents(
  env: Environment | undefined,
  selectTask: (id: string) => void,
  reload: () => Promise<void>,
) {
  const { message } = App.useApp()
  const [progress, setProgress] = useState<Run>()
  const [scheduled, setScheduled] = useState<Task>()
  const previousError = useRef('')
  useWire<{ message: string }>('service.error', (e) => {
    if (previousError.current !== e.message) void message.error(e.message)
    previousError.current = e.message
  })
  useWire<Run>('replay.progress', (run) => {
    setProgress(run)
    if (run.envId && run.envId !== env?.id) {
      if (run.taskId !== scheduled?.id)
        void api<Task>('/tasks/' + run.taskId)
          .then(setScheduled)
          .catch((e) => message.error(fault(e)))
    } else if (run.taskId) selectTask(run.taskId)
    if (!isActive(run)) void reload().catch((e) => message.error(fault(e)))
  })

  function onStart(run: Run) {
    setProgress((previous) => mergeStart(previous, run))
  }
  function clearProgress() {
    setProgress(undefined)
  }
  return { progress, scheduled, onStart, clearProgress }
}
