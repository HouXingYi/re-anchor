/**
 * 本文件职责：作为内置浏览器原生视图（Electron WebContentsView）的占位与几何坐标同步容器。
 * 在界面/业务链路中的位置：位于 Browser 组件下方主体区，通过实时上报 DOM 边界将原生浏览器窗口精准贴合到前端布局中。
 */

import type { RefObject } from 'react'
import { Globe2 } from 'lucide-react'

import { useNativeViewport } from '../hooks/useNativeViewport'

/**
 * 内置浏览器视口同步组件。
 * Electron 的 WebContentsView 是渲染进程的原生兄弟层，无法通过 CSS 定位或隐藏，
 * 因此需借助 ResizeObserver 与窗口 resize 监听将其绝对矩形坐标同步给桌面宿主。
 *
 * @param props.blocked 为 true 时主动隐藏原生视图（如切换工作区或弹出遮罩对话框期间）
 */
export function Viewport({
  blocked = false,
  viewportRef,
  dragging,
  frozenImage,
}: {
  blocked?: boolean
  viewportRef: RefObject<HTMLDivElement>
  dragging?: boolean
  frozenImage?: string
}) {
  const error = useNativeViewport(viewportRef, 'view.bounds', blocked)
  return (
    <div className="viewport" ref={viewportRef}>
      {dragging && frozenImage ? (
        <img className="viewport-freeze" src={frozenImage} alt="" draggable={false} />
      ) : (
        <div className="viewport-hint">
          <Globe2 size={28} />
          {error || (dragging ? '正在调整宽度…' : '正在连接内置浏览器…')}
        </div>
      )}
    </div>
  )
}
