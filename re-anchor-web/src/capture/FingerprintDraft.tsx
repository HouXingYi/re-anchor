import { useState, useEffect } from 'react'
import { Button, Input, Checkbox } from 'antd'

import type { Fingerprint, Step, PickedTarget, Evidence, Task } from '../contracts'
import { useAction, useStudio } from '../shared/hooks'
import { Sheet } from '../shared/components'
import { Bundle } from '../shared/TaskSummary'
import { api, invoke } from '../bridge'

import { canPublish, recheckEvidence } from './evidence'
import { IntentEditor } from './IntentEditor'
import { CandidateEditor } from './CandidateEditor'
import { useIntent } from './useIntent'
import { usePreview, type PageState } from './usePreview'

interface Props {
  pick: PickedTarget
  page: PageState
  steps: Step[]
  startUrl: string
  editing?: Task
  reset: () => void
  setPublishing: (pending: boolean) => void
}

/** Own just the selected target. Recording another target unmounts this draft and cancels its jobs. */
export function FingerprintDraft({
  pick,
  page,
  steps,
  startUrl,
  editing,
  reset,
  setPublishing,
}: Props) {
  const { env, reload } = useStudio()
  const state = useIntent(pick, editing)
  const { draft, fingerprint, intent, original, history } = state
  const results = usePreview(page, draft, fingerprint)
  const { report, raw, invalidate, preview } = results
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    if (!report) setConfirming(false)
  }, [report])

  function discard() {
    reset()
    void invoke('matcher.clear').catch(() => {})
  }
  async function publish(name: string) {
    if (!fingerprint || !report || raw || !canPublish(report)) return
    const fresh = await recheckEvidence(fingerprint, report)
    if (!fresh) {
      invalidate()
      setConfirming(false)
      await preview()
      throw Error('页面或目标已改变，请核对本次预览后重新保存。')
    }
    const saved = await api<Task>('/tasks/' + (editing?.id || 'new') + '/revisions', 'POST', {
      envId: env.id,
      name: name.trim(),
      fingerprint,
      startUrl,
      steps,
      parentRevision: editing?.activeRev ?? null,
      originalIntent: original,
      clarifications: history,
      confirmed: true,
      evidence: {
        decision: fresh.decision,
        hitCount: fresh.count,
        documentId: fresh.documentEpoch,
        sdkVersion: fresh.sdkVersion,
        contextRevision: fresh.contextRevision,
        verification: fresh.verification,
        missingUnits: fresh.missingUnits,
        conflicts: fresh.conflicts,
      },
    })
    discard()
    await reload(saved.taskId || saved.id)
  }
  return (
    <>
      <IntentEditor state={state} />
      <CandidateEditor
        state={state}
        results={results}
        requestPublish={() => setConfirming(true)}
        discard={discard}
      />
      {confirming && fingerprint && report && (
        <PublishDialog
          fp={fingerprint}
          report={report}
          editing={editing}
          initialName={editing?.name || intent.trim().slice(0, 30)}
          publish={publish}
          close={() => setConfirming(false)}
          setPublishing={setPublishing}
        />
      )}
    </>
  )
}

interface DialogProps {
  fp: Fingerprint
  report: Evidence
  editing?: Task
  initialName: string
  publish: (name: string) => Promise<void>
  close: () => void
  setPublishing: (busy: boolean) => void
}

function PublishDialog({
  fp,
  report,
  editing,
  initialName,
  publish,
  close,
  setPublishing,
}: DialogProps) {
  const { perform, pending } = useAction()
  const [confirmed, setConfirmed] = useState(false)
  const [name, setName] = useState(initialName)
  useEffect(() => {
    setPublishing(pending)
    return () => setPublishing(false)
  }, [pending, setPublishing])
  return (
    <Sheet title="确认指纹与匹配结果" locked={pending} close={close}>
      <label>
        {editing ? '任务名称' : '新任务名称'}
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
      </label>
      {editing && (
        <div className="note caution">
          本次发布将更新「{editing.name}」的生效版本，并保留 V{editing.activeRev} 历史记录。
        </div>
      )}
      <Bundle fp={fp} />
      <Checkbox checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)}>
        我已核对高亮的 {report?.count ?? 0} 个对象，符合上述意图
      </Checkbox>
      <Button
        block
        type="primary"
        loading={pending}
        disabled={!confirmed || !name.trim() || !canPublish(report)}
        onClick={() => perform(() => publish(name), '已保存至指纹库')}
      >
        确认发布 V{(editing?.activeRev || 0) + 1}
      </Button>
    </Sheet>
  )
}
