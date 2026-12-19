import type { RefObject } from 'react'
import { Button } from 'antd'
import { X } from 'lucide-react'
import { useNativeViewport } from '../hooks/useNativeViewport'

/** DevTools 原生视图的右侧占位，不影响隐藏中的采集组件。 */
export function DevToolsPane({
  blocked,
  viewId,
  viewportRef,
  dragging,
  frozenImage,
  close,
}: {
  blocked: boolean
  viewId: number
  viewportRef: RefObject<HTMLDivElement>
  dragging: boolean
  frozenImage?: string
  close: () => void
}) {
  const error = useNativeViewport(viewportRef, 'devtools.bounds', blocked, viewId)
  return (
    <section className="devtools-pane" data-testid="devtools-pane">
      <header className="devtools-title">
        <span>DevTools</span>
        <Button
          type="text"
          icon={<X size={16} />}
          title="关闭开发者工具 (F12)"
          aria-label="关闭开发者工具"
          data-testid="devtools-close"
          onClick={close}
        />
      </header>
      <div className="devtools-viewport" ref={viewportRef}>
        {dragging && frozenImage ? (
          <img className="viewport-freeze" src={frozenImage} alt="" draggable={false} />
        ) : (
          <div className="viewport-hint">
            {error || (dragging ? '正在调整宽度…' : '正在打开开发者工具…')}
          </div>
        )}
      </div>
    </section>
  )
}
