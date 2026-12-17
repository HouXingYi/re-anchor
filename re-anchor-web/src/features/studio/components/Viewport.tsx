/**
 * 本文件职责：作为内置浏览器原生视图（Electron WebContentsView）的占位与几何坐标同步容器。
 * 在界面/业务链路中的位置：位于 Browser 组件下方主体区，通过实时上报 DOM 边界将原生浏览器窗口精准贴合到前端布局中。
 */

import { useState, useRef, useLayoutEffect } from 'react'
import { Globe2 } from 'lucide-react'

import { useStudio } from '../../../shared/hooks/useStudio'
import { fault, invoke, hideView, standalone } from '../../../lib/bridge'

/**
 * 内置浏览器视口同步组件。
 * Electron 的 WebContentsView 是渲染进程的原生兄弟层，无法通过 CSS 定位或隐藏，
 * 因此需借助 ResizeObserver 与窗口 resize 监听将其绝对矩形坐标同步给桌面宿主。
 *
 * @param props.blocked 为 true 时主动隐藏原生视图（如切换工作区或弹出遮罩对话框期间）
 */
export function Viewport({ blocked = false }: { blocked?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const { workspace, envId, activeDialog } = useStudio()
  const hidden = blocked || activeDialog
  const [error, setError] = useState('')

  // 在布局提交阶段同步向宿主上报视口矩形；当弹窗打开、视图阻塞或组件卸载时立即隐藏原生视图
  useLayoutEffect(() => {
    const node = ref.current!
    if (standalone) return
    if (hidden) {
      void hideView().catch((e) => setError(fault(e)))
      return
    }
    // 窗口不可见时 requestAnimationFrame 可能被无限节流，因此直接同步上报边界，
    // 确保首个网页文档加载时原生视图表面就已经具备有效宽高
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
