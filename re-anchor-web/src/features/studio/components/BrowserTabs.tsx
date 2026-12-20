import { useEffect, useRef, type KeyboardEvent } from 'react'
import { Globe2, LoaderCircle, Plus, X } from 'lucide-react'
import type { ViewState } from './Browser'

/** 宿主维护的标签状态，每个标签归属自己的原生网页实例。 */
export type BrowserTab = ViewState & { id: string }
export type TabSnapshot = { tabs: BrowserTab[]; activeId?: string; activation: number }

function tabTitle(tab: BrowserTab) {
  if (tab.title?.trim()) return tab.title
  if (!tab.url) return '新标签页'
  try {
    return new URL(tab.url).hostname
  } catch {
    return tab.url
  }
}

/** 标签条只投影宿主状态，所有增删与切换实际由主进程执行。 */
export function BrowserTabs({
  tabs,
  activeId,
  dirty,
  pending,
  disabled,
  select,
  close,
  create,
}: {
  tabs: BrowserTab[]
  activeId?: string
  dirty: ReadonlySet<string>
  pending: ReadonlySet<string>
  disabled: boolean
  select: (id: string) => void
  close: (id: string) => void
  create: () => void
}) {
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  useEffect(() => {
    if (activeId)
      buttons.current.get(activeId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeId])

  function keyboard(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (disabled) return
    const count = tabs.length
    const next =
      event.key === 'ArrowLeft'
        ? (index - 1 + count) % count
        : event.key === 'ArrowRight'
          ? (index + 1) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : undefined
    if (next === undefined || !tabs[next]) return
    event.preventDefault()
    const id = tabs[next].id
    select(id)
    buttons.current.get(id)?.focus()
  }

  return (
    <div className="browser-tabs" data-testid="browser-tabs">
      <div className="browser-tab-list" role="tablist" aria-label="浏览器标签页">
        {tabs.map((tab, index) => {
          const title = tabTitle(tab)
          const active = tab.id === activeId
          return (
            <div
              key={tab.id}
              className={'browser-tab' + (active ? ' active' : '')}
              role="presentation"
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={title}
                disabled={disabled}
                title={tab.url || title}
                tabIndex={active ? 0 : -1}
                data-testid={'browser-tab-' + tab.id}
                ref={(node) => {
                  if (node) buttons.current.set(tab.id, node)
                  else buttons.current.delete(tab.id)
                }}
                onClick={() => select(tab.id)}
                onKeyDown={(event) => keyboard(event, index)}
              >
                {tab.loading ? <LoaderCircle className="spin" size={14} /> : <Globe2 size={14} />}
                <span className="browser-tab-title">{title}</span>
                {dirty.has(tab.id) && (
                  <span className="browser-tab-dirty" title="未保存的采集内容" />
                )}
              </button>
              <button
                type="button"
                className="browser-tab-close"
                title="关闭标签页"
                aria-label={'关闭 ' + title}
                data-testid={'tab-close-' + tab.id}
                disabled={disabled || pending.has(tab.id)}
                onClick={() => close(tab.id)}
              >
                <X size={14} />
              </button>
            </div>
          )
        })}
      </div>
      <button
        type="button"
        className="browser-tab-new"
        title="新建标签页 (Ctrl+T)"
        aria-label="新建标签页"
        data-testid="tab-new"
        disabled={disabled}
        onClick={create}
      >
        <Plus size={18} />
      </button>
    </div>
  )
}
