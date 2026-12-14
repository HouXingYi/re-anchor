import { Button } from 'antd'
import { Pause, Play, Square } from 'lucide-react'

import type { Run } from '../contracts'
import { invoke } from '../bridge'
import { useAction } from '../shared/hooks'

interface Props {
  run: Run
  disabled?: boolean
  compact?: boolean
}

export function RunControls({ run, disabled, compact }: Props) {
  const { pending, perform } = useAction()
  const paused = run.status === 'PAUSED'
  const toggleIcon = paused ? <Play size={15} /> : <Pause size={15} />
  const send = (command: 'replay.pause' | 'replay.resume' | 'replay.stop') =>
    perform(() => invoke(command, { runId: run.runId }))

  return (
    <div className="actions equal">
      <Button
        disabled={pending || disabled}
        icon={compact ? undefined : toggleIcon}
        onClick={() => send(paused ? 'replay.resume' : 'replay.pause')}
      >
        {paused ? '继续' : '暂停'}
      </Button>
      <Button
        danger
        disabled={pending || disabled}
        icon={compact ? undefined : <Square size={14} />}
        onClick={() => send('replay.stop')}
      >
        终止
      </Button>
    </div>
  )
}
