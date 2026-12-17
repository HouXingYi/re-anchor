/**
 * 本文件职责：实现采集面板上下分栏容器，支持鼠标指针拖拽、键盘方向键微调及双击恢复默认比例，折叠设置区时自动收紧下方高度。
 * 在界面/业务链路中的位置：位于 src/features/capture/components/，承载上方 AI 对话区（children）与下方目标配置区（settings）。
 */

import { useRef, useState, type ReactNode } from 'react'
import { GripHorizontal } from 'lucide-react'

/** 上方对话区默认占据的百分比高度。 */
const defaultShare = 43

/**
 * 可拖拽调整上下高度分配的采集面板分栏组件。
 *
 * @param props.collapsed 下方设置区是否已折叠为单行摘要
 * @param props.settings 下方目标配置区内容
 * @param props.children 上方 AI 对话区内容
 */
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

  /** 将拖拽或按键计算出的百分比钳制在 22% ~ 76% 的可用区间内。 */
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
