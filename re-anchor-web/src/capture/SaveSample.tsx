import { useState, useEffect } from 'react'
import { Button, Input, Select } from 'antd'

import type { Evidence, Task, SnapshotNode, Snapshot, Sample } from '../contracts'
import { useAction } from '../shared/hooks'
import { Sheet } from '../shared/components'
import { api, fault, invoke } from '../bridge'

function sampleKeys(node: SnapshotNode, key: string | undefined): string[] {
  const results = new Set<string>()
  function scan(n: SnapshotNode) {
    const value = key && n.attrs?.[key]
    if (value) results.add(value)
    n.children?.forEach(scan)
  }
  scan(node)
  return [...results]
}

export function SaveSample({ task, close }: { task: Task; close: () => void }) {
  const { perform, pending } = useAction()
  const [name, setName] = useState(task.name)
  const [description, setDescription] = useState('')
  const [expected, setExpected] = useState<string[]>([])
  const [groups, setGroups] = useState<Sample[]>([])
  const [id, setId] = useState('')
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [error, setError] = useState('')
  const group = groups.find((g) => g.id === id)
  useEffect(() => {
    Promise.all([
      invoke<Snapshot>('capture.snapshot', { fingerprint: task.fingerprint }),
      api<Sample[]>('/cases'),
    ])
      .then(([data, list]) => {
        setSnapshot(data)
        setGroups(list.filter((s) => s.source === 'snapshot'))
      })
      .catch((e) => setError(fault(e)))
  }, [task])
  const units = snapshot ? sampleKeys(snapshot.tree, task.fingerprint.units?.unitKey) : []
  return (
    <Sheet title="保存局部现场" close={close} locked={pending}>
      {error ? (
        <div className="note caution">{error}</div>
      ) : !snapshot ? (
        <p>正在读取局部结构…</p>
      ) : (
        <>
          <div className={'note ' + (snapshot.truncated ? 'caution' : '')}>
            {snapshot.count} 个节点 ·{' '}
            {snapshot.truncated
              ? '内容已截断，请缩小范围后重试'
              : '仅在本机核对静态结构，不运行原网页脚本'}
          </div>
          <label>
            保存到
            <Select
              className="full"
              value={id}
              onChange={setId}
              options={[
                { label: '新建现场用例', value: '' },
                ...groups.map((s) => ({ label: s.name + ' · V' + s.version, value: s.id })),
              ]}
            />
          </label>
          {!group && (
            <label>
              用例名称
              <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          <label>
            问题描述
            <Input
              value={description}
              placeholder="例如，订单换行后打开了相邻记录"
              maxLength={500}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label>
            独立标注预期对象
            <Select
              mode="tags"
              className="full"
              placeholder="输入业务标识并按回车"
              tokenSeparators={[',', '，']}
              value={expected}
              onChange={setExpected}
              options={units.map((value) => ({ value }))}
            />
          </label>
          <p className="muted">
            填写应命中的业务标识。未列入的对象视为应排除。保存前请核对样本中没有敏感信息。
          </p>
          <details>
            <summary>检查脱敏结构</summary>
            <pre>{JSON.stringify(snapshot.tree, null, 2)}</pre>
          </details>
          <Button
            block
            type="primary"
            disabled={snapshot.truncated || !expected.length || !(group || name.trim())}
            loading={pending}
            onClick={() =>
              perform(async () => {
                const actual = await invoke<Evidence>('matcher.preview', {
                  fingerprint: task.fingerprint,
                })
                await api(group ? '/cases/' + id + '/versions' : '/cases', 'POST', {
                  name: group?.name || name,
                  expectedVersion: group?.version,
                  description,
                  expected,
                  source: 'snapshot',
                  snapshot,
                  fingerprint: task.fingerprint,
                  actual: actual.items || [],
                  steps: task.steps,
                })
                close()
              }, '已保存至测试用例集')
            }
          >
            {group ? '追加现场版本' : '保存至测试用例集'}
          </Button>
        </>
      )}
    </Sheet>
  )
}
