import type { Run } from '../contracts'

export const isActive = (run?: Run) => run?.status === 'RUNNING' || run?.status === 'PAUSED'
// Progress can arrive before replay.start resolves, especially on zero-step runs.
export function mergeStart(previous: Run | undefined, started: Run) {
  return previous?.runId === started.runId && started.status === 'RUNNING' ? previous : started
}
