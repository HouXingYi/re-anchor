import { useState, useEffect } from 'react'

import type { Run, Repair } from '../contracts'
import { api, fault } from '../bridge'

import { isActive } from './runState'

export function useRunHistory(taskId: string, progress?: Run) {
  const [runs, setRuns] = useState<Run[]>([])
  const [repairs, setRepairs] = useState<Repair[]>([])
  const [refreshIndex, setRefreshIndex] = useState(0)
  const [error, setError] = useState('')
  const refresh = () => setRefreshIndex((previous) => previous + 1)
  useEffect(() => {
    if (isActive(progress)) return
    let active = true
    Promise.all([api<Run[]>('/runs?taskId=' + taskId), api<Repair[]>('/repairs?taskId=' + taskId)])
      .then(([records, queue]) => {
        if (active) {
          setRuns(records)
          setRepairs(queue)
          setError('')
        }
      })
      .catch((e) => {
        if (active) setError(fault(e))
      })
    return () => {
      active = false
    }
  }, [taskId, refreshIndex, progress?.runId, progress?.status])
  const latest =
    progress && (isActive(progress) || runs[0]?.runId !== progress.runId) ? progress : runs[0]
  const active = isActive(latest)
  const pendingRepairs = repairs.filter((r) =>
    ['PENDING', 'VALIDATING', 'VERIFIED'].includes(r.status),
  )

  return { latest, active, runs, error, pendingRepairs, refresh }
}
