import { useState, useEffect } from 'react'
import { Button } from 'antd'
import {
  CircleDot,
  Sparkles,
  SquareDashedMousePointer,
  MousePointerClick,
  Scan,
  Square,
} from 'lucide-react'

import { useAction, useStudio } from '../shared/hooks'
import { Heading, Mode } from '../shared/components'
import { Steps } from '../shared/TaskSummary'

import { useRecording, useBlocking } from './useRecording'
import { FingerprintLibrary } from './FingerprintLibrary'
import { FingerprintDraft } from './FingerprintDraft'

type CaptureProps = { lock: (locked: boolean) => void; page: { url: string; loading?: boolean } }

export function Capture({ lock, page }: CaptureProps) {
  const { perform, pending } = useAction()
  const blocking = useBlocking()
  const session = useRecording(page.url, blocking.stop)
  const { state, recording, picking } = session
  const { steps, startUrl, warning, target: pick, revision: editing } = state
  const [publishing, setPublishing] = useState(false)
  useEffect(() => {
    lock(recording || pending || publishing)
    return () => lock(false)
  }, [recording, pending, publishing, lock])
  return (
    <>
      <header className="panel-title">
        <h2>
          <Scan size={19} />
          元素采集
        </h2>
        <span className={'indicator ' + (recording ? 'live' : '')}>
          {picking ? '正在点选' : recording ? '录制中' : pick ? '已点选' : '就绪'}
        </span>
      </header>
      <section className="unit">
        <Heading extra={<span className="subtle">{steps.length} 步</span>}>操作路径</Heading>
        {editing && (
          <div className="note">
            正在修订「{editing.name}」V{editing.activeRev}，保留原操作路径。
          </div>
        )}
        <div className="actions equal">
          <Button
            type={recording || pick ? 'default' : 'primary'}
            disabled={pending || picking}
            danger={recording}
            icon={recording ? <Square size={14} /> : <CircleDot size={16} />}
            onClick={() => perform(session.toggleRecording)}
          >
            {recording ? '取消录制' : pick ? '重新录制' : '开始录制'}
          </Button>
          <Button
            type={recording ? 'primary' : 'default'}
            disabled={!recording || pending}
            icon={<MousePointerClick size={16} />}
            onClick={() => perform(session.togglePick)}
          >
            {picking ? '取消点选' : '点选目标'}
          </Button>
        </div>
        {recording || pick ? (
          <>
            <Steps steps={steps} startUrl={startUrl} />
            <p className="muted">
              {picking
                ? '在左侧页面点选目标。仅标记，不触发操作。'
                : recording
                  ? '在页面上完成前置操作，目标出现后点「点选目标」。'
                  : '已记录前置操作，复验不会点击目标。'}
            </p>
          </>
        ) : (
          <p className="muted">从可复现的起点录制，在目标出现后点选。请先完成业务网站登录。</p>
        )}
        {warning && (
          <p className="note caution" role="alert">
            {warning}
          </p>
        )}
      </section>

      {pick ? (
        <FingerprintDraft
          pick={pick}
          page={page}
          steps={steps}
          startUrl={startUrl}
          editing={editing}
          reset={session.reset}
          setPublishing={setPublishing}
        />
      ) : (
        <WaitingForTarget />
      )}
      <FingerprintLibrary
        recording={recording}
        hasTarget={!!pick}
        pending={pending}
        blocking={blocking}
        toggleBlocking={() => perform(blocking.toggle)}
        revise={session.revise}
      />
    </>
  )
}

function WaitingForTarget() {
  const { mode } = useStudio()
  return (
    <section className="unit">
      <Heading extra={<Mode value={mode} />}>
        <Sparkles size={15} className="accent" />
        匹配意图
      </Heading>
      <div className="empty mini">
        <SquareDashedMousePointer size={29} />
        <strong>等待点选元素</strong>
        <p>点选后可明确单个或整组范围，再核对高亮结果。</p>
      </div>
    </section>
  )
}
