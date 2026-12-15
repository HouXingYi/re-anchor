import { useEffect, useState } from 'react'
import { Button } from 'antd'
import { fault, invoke } from '../bridge'
import { Viewport } from '../studio/Viewport'
import type { MarkRequest } from './saveCase'

export function CaseMarker({ request, close }: { request: MarkRequest; close: () => void }) {
  const [count, setCount] = useState<number>()
  const [problem, setProblem] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let active = true
    let timer: number | undefined
    const fail = (e: unknown) => {
      if (active) setProblem(fault(e))
    }
    async function read() {
      if (!active) return
      const keys = await invoke<string[]>('snapshot.marked')
      if (!active) return
      setCount(keys.length)
      timer = window.setTimeout(() => void read().catch(fail), 350)
    }
    invoke('snapshot.show', { snapshot: request.snapshot, mark: true }).then(read).catch(fail)
    return () => {
      active = false
      window.clearTimeout(timer)
      void invoke('snapshot.hide').catch(() => {})
    }
  }, [request])
  async function finish(save: boolean) {
    setSaving(true)
    try {
      const keys = save ? await invoke<string[]>('snapshot.marked') : undefined
      if (save && !keys?.length) return
      request.finish(keys)
      close()
    } catch (e) {
      setProblem(fault(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="case-marker">
      <header className="line">
        <div className="flex">
          <h3>标记正确目标 · {request.name}</h3>
          <small>点击冻结页面中的目标，再点一次取消。只用于测试，不会改变访问策略。</small>
        </div>
        <Button disabled={saving} onClick={() => finish(false)}>
          取消
        </Button>
        <Button
          type="primary"
          data-testid="save-marks"
          disabled={saving || !count || !!problem}
          onClick={() => finish(true)}
        >
          保存标记 · {count ?? 0}
        </Button>
      </header>
      {problem ? (
        <div className="empty">{problem}</div>
      ) : count === undefined ? (
        <div className="empty">正在打开冻结页面…</div>
      ) : (
        <Viewport />
      )}
    </section>
  )
}
