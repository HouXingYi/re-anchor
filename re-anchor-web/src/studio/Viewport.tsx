import { useState, useRef, useLayoutEffect } from 'react'
import { Globe2 } from 'lucide-react'

import { useStudio } from '../shared/hooks'
import { fault, invoke, hideView, standalone } from '../bridge'

// WebContentsView is a native sibling of the renderer, so CSS cannot hide or position it.
export function Viewport({ blocked = false }: { blocked?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const { workspace, envId, activeDialog } = useStudio()
  const hidden = blocked || activeDialog
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const node = ref.current!
    if (standalone) return
    if (hidden) {
      void hideView().catch((e) => setError(fault(e)))
      return
    }
    // Hidden windows may throttle requestAnimationFrame indefinitely. The
    // native surface must already have bounds as its first document loads.
    const sync = () => {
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
    }
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    window.addEventListener('resize', sync)
    sync()
    return () => {
      window.removeEventListener('resize', sync)
      observer.disconnect()
      void hideView().catch(() => {})
    }
  }, [hidden, workspace, envId])
  return (
    <div className="viewport" ref={ref}>
      <div className="viewport-hint">
        <Globe2 size={28} />
        {error || '正在连接内置浏览器…'}
      </div>
    </div>
  )
}
