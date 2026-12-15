import { Button, Popconfirm } from 'antd'
import { ListChecks, RefreshCw, ShieldCheck } from 'lucide-react'
import { api } from '../bridge'
import type { Detail } from '../contracts'
import { health, parentOf, time } from '../shared/rules'
import { useAction, useStudio } from '../shared/hooks'

export function TodoList() {
  const { data, reload, switchTo } = useStudio()
  const { perform, pending } = useAction()
  const targets = new Map(data.targets.map((t) => [t.id, t]))
  return (
    <section className="surface todos">
      <header className="line">
        <div>
          <h1>自愈待办 · {data.todos.length}</h1>
          <p className="muted">连续 3 次满足出现条件却未命中时列入。连续 3 次恢复命中后移出。</p>
        </div>
        <Button loading={pending} icon={<RefreshCw size={14} />} onClick={() => perform(reload)}>
          刷新
        </Button>
      </header>
      {!data.todos.length ? (
        <div className="empty">
          <ListChecks size={36} />
          <h2>目前没有需要检查的目标</h2>
          <p>如果发现屏蔽失效，可在「访问策略」里直接发起 AI 自愈。</p>
          <Button icon={<ShieldCheck size={14} />} onClick={() => switchTo('policies')}>
            查看访问策略
          </Button>
        </div>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>待检查目标</th>
                <th>异常原因</th>
                <th>健康度</th>
                <th>最近命中</th>
                <th>处理</th>
              </tr>
            </thead>
            <tbody>
              {data.todos.map((item) => {
                const target = targets.get(item.targetId)
                if (!target) return null
                const { policy, rule } = parentOf(data, target)
                return (
                  <tr key={item.id}>
                    <td>
                      <strong>{target.name}</strong>
                      <p className="muted">
                        {policy?.name} / {rule?.name}
                      </p>
                    </td>
                    <td>{item.reason}</td>
                    <td>
                      <strong className="warn">{health(target)}</strong>
                    </td>
                    <td>{time(target.lastHitAt)}</td>
                    <td>
                      <div className="actions">
                        <Button
                          type="primary"
                          size="small"
                          disabled={pending}
                          onClick={() =>
                            perform(async () => {
                              const detail = await api<Detail>('/targets/' + target.id)
                              await switchTo('healing', {}, detail)
                            })
                          }
                        >
                          去修复
                        </Button>
                        <Popconfirm
                          title="从待办列表移出此提醒？"
                          okText="忽略"
                          cancelText="取消"
                          onConfirm={() =>
                            perform(async () => {
                              await api('/todos/' + item.id, 'DELETE')
                              await reload()
                            })
                          }
                        >
                          <Button size="small" type="text" disabled={pending}>
                            忽略
                          </Button>
                        </Popconfirm>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
