import { useState, useRef, useLayoutEffect, lazy, Suspense } from 'react'
import { Spin } from 'antd'
import { Globe2 } from 'lucide-react'

import { useStudio } from '../shared/hooks'
import { fault, invoke, hideView, standalone } from '../bridge'

const DemoPage = import.meta.env.DEV ? lazy(() => import('../demo/DemoPage')) : null

// WebContentsView is a native sibling of the renderer, so CSS cannot hide or position it.
export function Viewport({ blocked = false }: { blocked?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const { workspace, env } = useStudio()
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const node = ref.current!
    if (standalone) return
    if (blocked) {
      void hideView().catch((e) => setError(fault(e)))
      return
    }
    let frame = 0
    const sync = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const rect = node.getBoundingClientRect()
        const width = Math.max(0, Math.round(rect.width))
        const height = Math.max(0, Math.round(rect.height))
        void invoke('view.bounds', {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width,
          height,
          visible: width > 0 && height > 0,
        })
          .then(() => setError(''))
          .catch((e) => setError(fault(e)))
      })
    }
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    window.addEventListener('resize', sync)
    sync()
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', sync)
      observer.disconnect()
      void hideView().catch(() => {})
    }
  }, [blocked, workspace, env.id])
  return (
    <div className="viewport" ref={ref}>
      {standalone && DemoPage ? (
        <Suspense fallback={<Spin />}>
          <DemoPage />
        </Suspense>
      ) : (
        <div className="viewport-hint">
          <Globe2 size={28} />
          {error ||
            (workspace === 'replay' ? '授权复验后，在此查看执行画面' : '正在连接内置浏览器…')}
        </div>
      )}
    </div>
  )
}
