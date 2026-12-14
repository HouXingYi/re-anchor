import { useState, useEffect } from 'react'
import { Button, Checkbox, Select } from 'antd'
import { RotateCcw } from 'lucide-react'

import type { Revision, Task } from '../contracts'
import { time } from '../presentation'
import { useAction, useStudio } from '../shared/hooks'
import { Sheet } from '../shared/components'
import { Bundle } from '../shared/TaskSummary'
import { api, fault } from '../bridge'

export function Versions({ task, close }: { task: Task; close: () => void }) {
  const [versions, setVersions] = useState<Revision[]>([task])
  const [selected, choose] = useState(task.activeRev)
  const [agreed, agree] = useState(false)
  const { reload, busy } = useStudio()
  const { pending, perform, message } = useAction()
  useEffect(() => {
    api<Revision[]>('/tasks/' + task.id + '/revisions')
      .then(setVersions)
      .catch((e) => message.error(fault(e)))
  }, [task.id, task.activeRev])
  const rev = versions.find((item) => item.revision === selected) || task
  return (
    <Sheet title="指纹版本" close={close} locked={pending} width={600}>
      <Select
        aria-label="查看版本"
        className="full"
        value={selected}
        options={versions.map((v) => ({
          value: v.revision,
          label:
            'V' +
            v.revision +
            (v.revision === task.activeRev ? ' · 当前' : '') +
            ' · ' +
            time(v.confirmedAt),
        }))}
        onChange={(v) => {
          choose(v)
          agree(false)
        }}
      />
      <Bundle fp={rev.fingerprint} task={{ ...task, ...rev }} />
      {selected !== task.activeRev && (
        <>
          <p className="note caution">
            将基于 V{selected} 生成新版本。路径改变后，定时授权会失效。
          </p>
          <Checkbox checked={agreed} onChange={(e) => agree(e.target.checked)}>
            已核对版本、意图及路径
          </Checkbox>
          <Button
            loading={pending}
            disabled={!agreed || busy}
            icon={<RotateCcw size={15} />}
            onClick={() =>
              perform(async () => {
                await api('/tasks/' + task.id + '/rollback', 'POST', {
                  expectedRev: task.activeRev,
                  revision: selected,
                  confirmed: true,
                })
                await reload(task.id)
                close()
              }, '已回退并保留历史版本')
            }
          >
            回退到 V{selected}
          </Button>
        </>
      )}
    </Sheet>
  )
}
