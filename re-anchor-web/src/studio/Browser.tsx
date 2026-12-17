import { useState } from 'react'
import { Button, Input } from 'antd'
import {
  ArrowLeft,
  ArrowRight,
  Globe2,
  LoaderCircle,
  Maximize2,
  Minimize2,
  RotateCw,
  House,
  Star,
} from 'lucide-react'

import { useAction, useStudio } from '../shared/hooks'
import { invoke, standalone } from '../bridge'

import { validURL } from './navigation'
import { Viewport } from './Viewport'

export interface ViewState {
  url: string
  title?: string
  bookmarkUrl?: string
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
}

export function Browser({
  page,
  collapsed,
  toggle,
  blocked,
  start,
  bookmark,
}: {
  page: ViewState
  collapsed: boolean
  toggle: () => void
  blocked: boolean
  start?: { label: string; open: () => void }
  bookmark?: { saved: boolean; unavailable: boolean; pending: boolean; toggle: () => void }
}) {
  const { envId, busy } = useStudio()
  // Focus alone must not freeze the address after an in-page link or redirect.
  const [draft, setDraft] = useState<string>()
  const { perform } = useAction()
  const navigate = () =>
    perform(async () => {
      const url = validURL(draft ?? page.url)
      await invoke('view.navigate', { url, envId })
      setDraft((current) => (current === draft ? undefined : current))
    })
  return (
    <section className="browser">
      <div className="toolbar">
        {start && (
          <Button
            type="text"
            disabled={busy || blocked}
            title={start.label}
            aria-label={start.label}
            data-testid="browser-home"
            icon={<House size={16} />}
            onClick={start.open}
          />
        )}
        <>
          {(
            [
              ['back', '后退', ArrowLeft, page.canGoBack],
              ['forward', '前进', ArrowRight, page.canGoForward],
              ['reload', '刷新', RotateCw, true],
            ] as const
          ).map(([method, title, Icon, available]) => (
            <Button
              key={method}
              disabled={standalone || busy || !available}
              title={title}
              aria-label={title}
              type="text"
              icon={<Icon size={16} />}
              onClick={() => perform(() => invoke('view.' + method))}
            />
          ))}
        </>
        <Input
          prefix={page.loading ? <LoaderCircle size={15} className="spin" /> : <Globe2 size={15} />}
          className="address"
          aria-label="页面地址"
          title={page.title}
          value={draft ?? page.url}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => setDraft(undefined)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setDraft(undefined)
          }}
          onPressEnter={() => {
            if (!standalone && !busy) void navigate()
          }}
          readOnly={standalone || busy}
          suffix={
            !standalone ? (
              <button
                className="go"
                aria-label="访问网址"
                disabled={busy}
                onMouseDown={(e) => e.preventDefault()}
                onClick={navigate}
              >
                <ArrowRight size={16} />
              </button>
            ) : null
          }
        />
        {!standalone && bookmark && (
          <Button
            type="text"
            className={'bookmark-toggle' + (bookmark.saved ? ' saved' : '')}
            disabled={busy || bookmark.unavailable}
            loading={bookmark.pending}
            title={bookmark.saved ? '取消收藏当前网页' : '将当前网址收藏到常用网站'}
            aria-label={bookmark.saved ? '已收藏，点击取消收藏' : '收藏当前网页'}
            aria-pressed={bookmark.saved}
            data-testid="bookmark-toggle"
            icon={<Star size={17} fill={bookmark.saved ? 'currentColor' : 'none'} />}
            onClick={bookmark.toggle}
          >
            {bookmark.saved ? '已收藏' : '收藏'}
          </Button>
        )}
        <Button
          type="text"
          aria-label={collapsed ? '展开工具面板' : '收起工具面板'}
          title={collapsed ? '展开面板' : '收起面板'}
          icon={collapsed ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          onClick={toggle}
        />
      </div>
      <Viewport blocked={blocked} />
    </section>
  )
}
