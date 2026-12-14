import { useState, useEffect } from 'react'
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
  const { workspace, env, busy } = useStudio()
  const readOnly = workspace === 'replay'
  const [text, setText] = useState(page.url)
  const [editing, setEditing] = useState(false)
  const { perform } = useAction()
  useEffect(() => {
    if (!editing) setText(page.url)
  }, [page.url, editing])
  const navigate = () =>
    perform(() => invoke('view.navigate', { url: validURL(text), envId: env.id }))
  return (
    <section className="browser">
      <div className="toolbar">
        {!readOnly && (
          <>
            {(
              [
                ['back', '后退', ArrowLeft],
                ['forward', '前进', ArrowRight],
                ['reload', '刷新', RotateCw],
              ] as const
            ).map(([method, title, Icon]) => (
              <Button
                key={method}
                disabled={standalone || busy}
                title={title}
                aria-label={title}
                type="text"
                icon={<Icon size={16} />}
                onClick={() => perform(() => invoke('view.' + method))}
              />
            ))}
          </>
        )}
        {readOnly && <span className="badge">只读回放</span>}
        <Input
          prefix={page.loading ? <LoaderCircle size={15} className="spin" /> : <Globe2 size={15} />}
          className="address"
          aria-label="页面地址"
          title={page.title}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={(e) => {
            setEditing(true)
            e.target.select()
          }}
          onBlur={() => setEditing(false)}
          onPressEnter={() => {
            if (!standalone && !readOnly && !busy) void navigate()
          }}
          readOnly={readOnly || standalone || busy}
          suffix={
            !readOnly && !standalone ? (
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
        {!readOnly && !standalone && (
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
