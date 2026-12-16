import { useState } from 'react'
import { Button, Input } from 'antd'
import { Pencil, Trash2 } from 'lucide-react'

import type { Environment } from '../contracts'
import { useAction, useStudio } from '../shared/hooks'
import { Sheet } from '../shared/components'
import { api, invoke } from '../bridge'
import { loadListing } from './useEnvironments'

export function EnvironmentManager({
  close,
  envs,
  refresh,
}: {
  close: () => void
  envs: Environment[]
  refresh: (id?: string) => Promise<void>
}) {
  const [editId, setEditId] = useState('')
  const [name, setName] = useState('')
  const [remove, setRemove] = useState('')
  const { perform, pending } = useAction()
  const { env } = useStudio()
  function save() {
    if (!name.trim()) return
    void perform(async () => {
      const updated = await api<Environment>(
        editId ? '/environments/' + editId : '/environments',
        editId ? 'PATCH' : 'POST',
        { name: name.trim() },
      )
      await refresh(editId ? env.id : updated.id)
      close()
    })
  }
  return (
    <Sheet title="管理浏览器环境" close={close} locked={pending}>
      <p className="muted">
        每个环境独立保存本机的网站登录状态和账号下的访问策略。改名不会影响会话。
      </p>
      <div className="env-list">
        {envs.map((item) => (
          <div className="line" key={item.id}>
            <strong>
              {item.name} {env.id === item.id && <span className="badge">当前</span>}
            </strong>
            <div className="actions">
              <Button
                type="text"
                title="改名"
                icon={<Pencil size={15} />}
                onClick={() => {
                  setEditId(item.id)
                  setName(item.name)
                  setRemove('')
                }}
              />
              <Button
                type="text"
                title="删除"
                danger
                disabled={envs.length < 2 || item.id === env.id}
                icon={<Trash2 size={15} />}
                onClick={() => {
                  void perform(async () => {
                    const listing = await loadListing(item.id)
                    if (listing.policies.length)
                      throw Error('这个环境中还有访问策略，请先删除相关策略。')
                    setRemove(item.id)
                  })
                }}
              />
            </div>
          </div>
        ))}
      </div>
      {remove ? (
        <>
          <div className="note caution">
            将永久清除此环境的登录记录、站点数据，以及测试实验室中的独立用例与报告，无法恢复。
          </div>
          <div className="actions end">
            <Button onClick={() => setRemove('')}>取消</Button>
            <Button
              danger
              type="primary"
              loading={pending}
              onClick={() =>
                perform(async () => {
                  await invoke('environment.clear', { envId: remove })
                  await api('/environments/' + remove + '?partitionCleared=true', 'DELETE')
                  setRemove('')
                  await refresh(env.id)
                })
              }
            >
              清除并删除
            </Button>
          </div>
        </>
      ) : (
        <div className="actions">
          <Input
            className="flex"
            aria-label="环境名称"
            placeholder={editId ? '新名称' : '输入新环境名称'}
            value={name}
            maxLength={48}
            onChange={(e) => setName(e.target.value)}
            onPressEnter={save}
          />
          {editId && (
            <Button
              onClick={() => {
                setEditId('')
                setName('')
              }}
            >
              取消
            </Button>
          )}
          <Button type="primary" disabled={!name.trim()} loading={pending} onClick={save}>
            {editId ? '确认改名' : '新建环境'}
          </Button>
        </div>
      )}
      <p className="muted">删除前请切换到其他环境，且确保待删除环境没有关联策略。</p>
    </Sheet>
  )
}
