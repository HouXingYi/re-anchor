import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import { flushSync } from 'react-dom'
import { invoke } from '../../../lib/bridge'
import { nativeBounds } from './useNativeViewport'

const defaultWidth = 400
const minPanelWidth = 320
const minBrowserWidth = 480
// 工作区左右各 12px 留白，加上 6px 拖动条。
const layoutSpacing = 30
const storageKey = 're-anchor.panel-width'

const maxWidth = (windowWidth: number) =>
  Math.max(minPanelWidth, windowWidth - minBrowserWidth - layoutSpacing)
const clampWidth = (width: number, windowWidth: number) =>
  Math.round(Math.min(Math.max(minPanelWidth, width), maxWidth(windowWidth)))

function readWidth() {
  try {
    const width = Number.parseFloat(localStorage.getItem(storageKey) ?? '')
    if (Number.isFinite(width)) return Math.max(minPanelWidth, width)
  } catch {
    // 存储不可用时仍可正常调整分栏。
  }
  return defaultWidth
}

function saveWidth(width: number) {
  try {
    localStorage.setItem(storageKey, String(width))
  } catch {
    // 宽度仍在本次会话中有效。
  }
}

type FrozenImages = { page?: string; devtools?: string }
type Drag = {
  token: string
  tabId?: string
  activation?: number
  pointer: number
  element: HTMLDivElement
  startX: number
  startWidth: number
  width: number
  frame?: number
}

/**
 * 保留一个采集与 DevTools 共享的宽度。拖动时由桌面端冻结原生层，
 * 自由调整 DOM 布局，结束后一次提交最终坐标再恢复两个原生视图。
 */
export function usePanelResize(
  enabled: boolean,
  pageRef: RefObject<HTMLDivElement>,
  devtoolsRef: RefObject<HTMLDivElement>,
  report: (error: unknown) => void,
  tabId?: string,
  activation?: number,
) {
  const [preferred, setPreferred] = useState(readWidth)
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth)
  const width = clampWidth(preferred, windowWidth)
  const [dragging, setDragging] = useState(false)
  const [draggingTab, setDraggingTab] = useState<string>()
  const [images, setImages] = useState<FrozenImages>({})
  const current = useRef<Drag>()
  const alive = useRef(true)
  const reportRef = useRef(report)
  reportRef.current = report

  useEffect(() => {
    const resize = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  const finish = useCallback(
    (commit: boolean) => {
      const drag = current.current
      if (!drag) return
      current.current = undefined
      if (drag.frame !== undefined) cancelAnimationFrame(drag.frame)
      if (drag.element.hasPointerCapture(drag.pointer))
        drag.element.releasePointerCapture(drag.pointer)

      // 指针可能在截图返回前松开。先提交最终宽度，读取实际占位区，再恢复原生层。
      if (commit) {
        const finalWidth = clampWidth(drag.width, window.innerWidth)
        flushSync(() => setPreferred(finalWidth))
        saveWidth(finalWidth)
      }
      const payload = {
        active: false,
        token: drag.token,
        ...(drag.tabId !== undefined && { tabId: drag.tabId }),
        ...(drag.activation !== undefined && { activation: drag.activation }),
        ...(commit && {
          page: nativeBounds(pageRef.current),
          ...(devtoolsRef.current && { devtools: nativeBounds(devtoolsRef.current) }),
        }),
      }
      void invoke('view.freeze', payload)
        .catch((error) => {
          if (alive.current && commit) reportRef.current(error)
        })
        .finally(() => {
          if (alive.current && !current.current) {
            setDragging(false)
            setDraggingTab(undefined)
            setImages({})
          }
        })
    },
    [pageRef, devtoolsRef],
  )

  useLayoutEffect(() => {
    if (
      !enabled ||
      (current.current &&
        (current.current.tabId !== tabId || current.current.activation !== activation))
    )
      finish(false)
  }, [enabled, finish, tabId, activation])

  useEffect(() => {
    alive.current = true
    const blur = () => finish(true)
    const release = (event: globalThis.PointerEvent) => {
      if (current.current?.pointer === event.pointerId) finish(true)
    }
    window.addEventListener('blur', blur)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      alive.current = false
      window.removeEventListener('blur', blur)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      finish(false)
    }
  }, [finish])

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!enabled || event.button !== 0 || current.current) return
    event.preventDefault()
    const drag: Drag = {
      token: crypto.randomUUID(),
      tabId,
      activation,
      pointer: event.pointerId,
      element: event.currentTarget,
      startX: event.clientX,
      startWidth: width,
      width,
    }
    drag.element.setPointerCapture(drag.pointer)
    current.current = drag
    setDragging(true)
    setDraggingTab(tabId)
    setImages({})
    void invoke<FrozenImages>('view.freeze', {
      active: true,
      token: drag.token,
      ...(tabId !== undefined && { tabId }),
      ...(activation !== undefined && { activation }),
    })
      .then((result) => {
        if (current.current === drag) setImages(result ?? {})
      })
      .catch((error) => {
        if (current.current !== drag) return
        finish(true)
        reportRef.current(error)
      })
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const drag = current.current
    if (!drag || drag.pointer !== event.pointerId) return
    drag.width = clampWidth(drag.startWidth + drag.startX - event.clientX, window.innerWidth)
    if (drag.frame !== undefined) return
    drag.frame = requestAnimationFrame(() => {
      drag.frame = undefined
      if (current.current === drag) setPreferred(drag.width)
    })
  }

  function release(event: PointerEvent<HTMLDivElement>) {
    if (current.current?.pointer === event.pointerId) finish(true)
  }

  function changeWidth(next: number) {
    if (!enabled || current.current) return
    const value = clampWidth(next, window.innerWidth)
    setPreferred(value)
    saveWidth(value)
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const next =
      event.key === 'ArrowLeft'
        ? width + 24
        : event.key === 'ArrowRight'
          ? width - 24
          : event.key === 'Home'
            ? minPanelWidth
            : event.key === 'End'
              ? maxWidth(window.innerWidth)
              : undefined
    if (next === undefined) return
    event.preventDefault()
    changeWidth(next)
  }

  return {
    width,
    dragging: dragging && draggingTab === tabId,
    images: draggingTab === tabId ? images : {},
    resizer: {
      role: 'separator',
      'aria-orientation': 'vertical' as const,
      'aria-label': '调整左右分栏宽度',
      'aria-valuemin': minPanelWidth,
      'aria-valuemax': maxWidth(windowWidth),
      'aria-valuenow': width,
      'aria-disabled': !enabled,
      tabIndex: enabled ? 0 : -1,
      onPointerDown: start,
      onPointerMove: move,
      onPointerUp: release,
      onPointerCancel: release,
      onLostPointerCapture: release,
      onDoubleClick: () => changeWidth(defaultWidth),
      onKeyDown,
    },
  }
}
