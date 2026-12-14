import type { Step, PickedTarget, Task } from '../contracts'
import { label } from '../presentation'

// A picked target freezes the existing path. Only recording and picking accept new steps.
export type RecordingState = {
  phase: 'idle' | 'record' | 'pick' | 'editing'
  steps: Step[]
  startUrl: string
  warning: string
  target?: PickedTarget
  revision?: Task
}

export type RecordingAction =
  | { type: 'reset' }
  | { type: 'start'; url: string }
  | { type: 'togglePick' }
  | { type: 'cancelPick' }
  | { type: 'step'; step: Step }
  | { type: 'warning'; reason: string }
  | { type: 'picked'; target: PickedTarget }
  | { type: 'revise'; task: Task }

export const initialRecording: RecordingState = {
  phase: 'idle',
  steps: [],
  startUrl: '',
  warning: '',
}

export function recordingReducer(state: RecordingState, action: RecordingAction): RecordingState {
  switch (action.type) {
    case 'reset':
      return initialRecording
    case 'start':
      return { ...initialRecording, phase: 'record', startUrl: action.url }
    case 'togglePick':
      if (state.phase !== 'pick' && state.phase !== 'record') return state
      return { ...state, phase: state.phase === 'pick' ? 'record' : 'pick' }
    case 'cancelPick':
      return state.phase === 'pick' ? { ...state, phase: 'record' } : state
    case 'step':
      return state.phase === 'record' || state.phase === 'pick'
        ? { ...state, steps: [...state.steps, action.step] }
        : state
    case 'warning':
      return {
        ...state,
        warning:
          label(action.reason) +
          (state.phase === 'pick' ? '，请重新点选。' : '，该操作未录入路径。'),
      }
    case 'picked': {
      const { target } = action
      const candidates = target.candidates?.length
        ? target.candidates
        : [{ name: '目标元素', fingerprint: target.fingerprint }]
      return { ...state, phase: 'editing', warning: '', target: { ...target, candidates } }
    }
    case 'revise': {
      const { task } = action
      const { fingerprint, steps, startUrl } = task
      const target = {
        intent: fingerprint.intent,
        fingerprint,
        candidates: [{ name: '当前生效版本', fingerprint }],
      }
      return { ...initialRecording, phase: 'editing', target, steps, startUrl, revision: task }
    }
  }
}
