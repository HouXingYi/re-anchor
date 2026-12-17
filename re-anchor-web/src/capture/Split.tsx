import { useRef, useState, type ReactNode } from 'react'
import { GripHorizontal } from 'lucide-react'

const defaultShare = 43

export function Split({
  collapsed,
  settings,
  children,
}: {
  collapsed: boolean
  settings: ReactNode
  children: ReactNode
}) {
  const [share, set] = useState(defaultShare)
  const root = useRef<HTMLDivElement>(null)
  function adjust(value: number) {
    set(Math.max(22, Math.min(76, Math.round(value))))
  }
  return (
    <div
      className="cap-split"
      ref={root}
      style={{
        gridTemplateRows: collapsed
          ? 'minmax(0, 1fr) 12px auto'
          : 'minmax(150px, min(' + share + '%, 100% - 125px)) 12px minmax(0, 1fr)',
      }}
    >
      {children}
      <div
        className="cap-drag"
        role="separator"
        aria-label="调整配置和对话的高度"
        aria-orientation="horizontal"
        aria-valuemin={22}
        aria-valuemax={76}
        aria-valuenow={share}
        aria-disabled={collapsed}
        title="上下拖动调整高度，双击恢复默认布局"
        onDoubleClick={() => {
          if (!collapsed) set(defaultShare)
        }}
        tabIndex={collapsed ? -1 : 0}
        onPointerDown={(e) => {
          if (!collapsed) e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (!root.current || collapsed || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          const bounds = root.current.getBoundingClientRect()
          adjust(((e.clientY - bounds.top) / bounds.height) * 100)
        }}
        onKeyDown={(e) => {
          if (collapsed || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
          e.preventDefault()
          adjust(share + (e.key === 'ArrowUp' ? -5 : 5))
        }}
      >
        <GripHorizontal size={16} />
      </div>
      <div className="cap-settings">{settings}</div>
    </div>
  )
}
