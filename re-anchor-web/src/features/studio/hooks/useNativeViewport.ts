import { useLayoutEffect, useState, type RefObject } from 'react'
import { fault, invoke, standalone } from '../../../lib/bridge'
import { useStudio } from '../../../shared/hooks/useStudio'

/** 将 React 占位区转换成 Electron 原生视图的客户区矩形。 */
export function nativeBounds(node: HTMLElement | null) {
  const rect = node?.getBoundingClientRect()
  const width = Math.max(0, Math.round(rect?.width ?? 0))
  const height = Math.max(0, Math.round(rect?.height ?? 0))
  return {
    x: Math.max(0, Math.round(rect?.x ?? 0)),
    y: Math.max(0, Math.round(rect?.y ?? 0)),
    width,
    height,
    visible: width > 0 && height > 0,
  }
}

/** 统一同步网页与 DevTools 的位置，在弹窗、切页及卸载时隐藏原生层。 */
export function useNativeViewport(
  ref: RefObject<HTMLDivElement>,
  method: 'view.bounds' | 'devtools.bounds',
  blocked: boolean,
  viewId?: number,
) {
  const { workspace, envId, activeDialog, tabId, tabActivation } = useStudio()
  const hidden = blocked || activeDialog
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    const node = ref.current
    if (standalone || !node) return
    const syncBounds = (element: HTMLElement | null) =>
      invoke(method, {
        ...nativeBounds(element),
        ...(tabId !== undefined && { tabId }),
        ...(tabActivation !== undefined && { activation: tabActivation }),
        ...(viewId !== undefined && { viewId }),
      })
    const hide = () => syncBounds(null)
    if (hidden) {
      void hide().catch((e) => setError(fault(e)))
      return
    }
    // 窗口不可见时动画帧可能受节流，直接同步首帧与 ResizeObserver 的变更。
    const sync = () => {
      void syncBounds(node)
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
      void hide().catch(() => {})
    }
  }, [hidden, workspace, envId, method, ref, viewId, tabId, tabActivation])
  return error
}
