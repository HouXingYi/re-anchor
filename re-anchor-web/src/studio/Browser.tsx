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
} from 'lucide-react'

import { useAction, useStudio } from '../shared/hooks'
import { invoke, standalone } from '../bridge'

import { validURL, defaultURL } from './navigation'
import { Viewport } from './Viewport'

export interface ViewState {
  url: string
  title?: string
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
}

export function Browser({
  page,
  collapsed,
  toggle,
  blocked,
}: {
  page: ViewState
  collapsed: boolean
  toggle: () => void
  blocked: boolean
}) {
  const { env, busy } = useStudio()
  // Focus alone must not freeze the address after an in-page link or redirect.
  const [draft, setDraft] = useState<string>()
  const { perform } = useAction()
  const navigate = () =>
    perform(async () => {
      const url = validURL(draft ?? page.url)
      await invoke('view.navigate', { url, envId: env.id })
      setDraft((current) => (current === draft ? undefined : current))
    })
  return (
    <section className="browser">
      <div className="toolbar">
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
        {!standalone && (
          <Button
            type="text"
            className="fixture-link"
            disabled={busy}
            onClick={() =>
              perform(() => invoke('view.navigate', { envId: env.id, url: defaultURL }))
            }
          >
            履约示例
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
