/**
 * 本文件职责：渲染内置浏览器的顶部工具栏（返回起始页、后退/前进/刷新、地址栏、星标收藏、折叠右侧采集面板）及下方 Viewport 容器。
 * 在界面/业务链路中的位置：位于 Studio 浏览态左侧主区，与右侧 Capture 采集面板并列协作。
 */

import { useState, type RefObject } from 'react'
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
  Code2,
} from 'lucide-react'

import { useAction, useStudio } from '../../../shared/hooks/useStudio'
import { invoke, standalone } from '../../../lib/bridge'

import { validURL } from '../services/navigation'
import { Viewport } from './Viewport'

/** 桌面宿主通过 view.changed 推送的内置浏览器当前页面状态。 */
export interface ViewState {
  url: string
  title?: string
  blocked?: string
  blockedPolicyId?: string
  bookmarkUrl?: string
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
}

/**
 * 内置浏览器外壳组件，承载导航控制条与原生网页视口。
 *
 * @param props.page 当前加载网页的地址、标题、加载态与前进/后退可用状态
 * @param props.collapsed 右侧采集面板是否已收起
 * @param props.toggle 切换右侧采集面板展开/收起回调
 * @param props.blocked 是否暂时隐藏原生视口（如弹窗或切换过渡期）
 * @param props.start 返回起始页或常用网站库按钮配置
 * @param props.bookmark 地址栏星标收藏按钮状态与切换回调
 */
export function Browser({
  page,
  collapsed,
  toggle,
  blocked,
  start,
  bookmark,
  devtools,
  viewportRef,
  dragging,
  frozenImage,
}: {
  page: ViewState
  collapsed: boolean
  toggle: () => void
  blocked: boolean
  start?: { label: string; open: () => void }
  bookmark?: { saved: boolean; unavailable: boolean; pending: boolean; toggle: () => void }
  devtools: { open: boolean; disabled: boolean; toggle: () => void }
  viewportRef: RefObject<HTMLDivElement>
  dragging: boolean
  frozenImage?: string
}) {
  const { envId, busy, tabId, tabActivation } = useStudio()
  // 仅在用户实际键入时才保存草稿地址；单纯聚焦不会冻结地址栏，避免页面内跳转或重定向后地址显示过期
  const [draft, setDraft] = useState<string>()
  const { perform } = useAction()

  /** 校验地址栏文本并驱动内置浏览器跳转到目标网址。 */
  const navigate = () =>
    perform(async () => {
      const url = validURL(draft ?? page.url)
      await invoke('view.navigate', { url, envId, tabId, activation: tabActivation })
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
              disabled={
                standalone || (busy && !(method === 'reload' && page.blocked)) || !available
              }
              title={title}
              aria-label={title}
              type="text"
              icon={<Icon size={16} />}
              onClick={() =>
                perform(() => invoke('view.' + method, { tabId, activation: tabActivation }))
              }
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
        {!standalone && (
          <Button
            type="text"
            className="devtools-toggle"
            title="开发者工具 (F12)"
            aria-label="开发者工具 (F12)"
            aria-pressed={devtools.open}
            data-testid="devtools-toggle"
            disabled={blocked || devtools.disabled}
            icon={<Code2 size={16} />}
            onClick={devtools.toggle}
          >
            F12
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
      <Viewport
        blocked={blocked}
        viewportRef={viewportRef}
        dragging={dragging}
        frozenImage={frozenImage}
      />
    </section>
  )
}
