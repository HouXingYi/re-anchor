/**
 * 本文件职责：工作台主容器组件，协调「浏览与采集」和「访问策略」两大工作区、原生浏览态/起始页/书签库切换、全局上下文注入及宿主实时事件处理。
 * 在界面/业务链路中的位置：位于 AccountGate 登录通过后的顶层业务根节点，串联 Browser、Capture、BookmarkViews 与 Policies 全部核心界面。
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { App, Button, Spin } from 'antd'
import { WifiOff } from 'lucide-react'
import type { Workspace, Destination } from '../../lib/contracts'
import { StudioContext, useWire, useAction } from '../../shared/hooks/useStudio'
import { captureConflict } from '../../shared/utils/rules'
import { fault, hideView, invoke, setWorkspace, stopPreview } from '../../lib/bridge'
import { Capture } from '../capture/Capture'
import { Policies } from '../policies/Policies'
import { validURL } from './services/navigation'
import { Browser, type ViewState } from './components/Browser'
import { DevToolsPane } from './components/DevToolsPane'
import { useAgentMode } from './hooks/useAgentMode'
import { usePanelResize } from './hooks/usePanelResize'
import { useWorkspace } from './hooks/useWorkspace'
import { Logo, Navigation } from './components/WorkspaceNav'
import {
  BookmarkEditor,
  BookmarkLibrary,
  StartPage,
  type BookmarkEdit,
  type LibraryQuery,
} from './components/BookmarkViews'
import {
  bookmarkName,
  matchBookmark,
  removeBookmark,
  saveBookmark,
  type Bookmark,
  type PageLink,
} from './services/bookmarks'

/** 浏览工作区内的三级屏幕状态：起始页、常用网站库、内置网页与采集视图。 */
type BrowseScreen = 'home' | 'library' | 'page'

/**
 * 工作台主界面组件。
 *
 * 状态流转说明：
 * 1. 启动时通过 useWorkspace 完成环境绑定与数据拉取，失败则展示重连/退出界面。
 * 2. 通过 StudioContext 向下分发环境 ID、全量策略清单、实时命中目标 ID、AI 模式、弹窗遮挡态与工作区切换函数。
 * 3. 监听桌面宿主推送的 view.changed、policy.status、matcher.blocked 与 service.error 实时事件。
 *
 * @param props.name 当前登录账号昵称
 * @param props.logout 退出登录回调
 */
export function Studio({ name, logout }: { name: string; logout: () => Promise<void> }) {
  const { message } = App.useApp()
  const { perform, pending: signingOut } = useAction()
  const { perform: bookmarkAction, pending: savingBookmark } = useAction()
  const [workspace, setSpace] = useState<Workspace>('browse')
  const [destination, choose] = useState<Destination>({})
  const [collapsed, setCollapsed] = useState(false)
  const [devtoolsId, setDevtoolsId] = useState<number>()
  const devtoolsOpen = devtoolsId !== undefined
  const viewportRef = useRef<HTMLDivElement>(null)
  const devtoolsRef = useRef<HTMLDivElement>(null)
  const [activeDialog, setDialog] = useState(false)
  const [locked, setLocked] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [page, setPage] = useState<ViewState>({ url: '' })
  const [screen, setBrowseScreen] = useState<BrowseScreen>()
  const [returnTo, setReturnTo] = useState<'home' | 'library'>('home')
  const [recent, setRecent] = useState<PageLink>()
  const [bookmarkEditor, setBookmarkEditor] = useState<{ item?: BookmarkEdit }>()
  const [bookmarkRevision, setBookmarkRevision] = useState(0)
  const [filters, setFilters] = useState<LibraryQuery>({ page: 1, query: '', sort: 'recent' })
  const [bookmarkMatch, setBookmarkMatch] = useState<{ url: string; item: Bookmark | null }>()
  const [hits, setHits] = useState<string[]>([])
  const mode = useAgentMode()
  const busy = locked || switching || signingOut
  const report = (error: unknown) => {
    void message.error(fault(error))
  }
  const { envId, data, reload, loading, error, initialize, resumed } = useWorkspace()
  // 未手动切换浏览屏幕前，若启动阶段已恢复上次网页则直接进入 page，否则展示起始页 home
  const browseScreen = screen ?? (resumed ? 'page' : 'home')
  const browser = workspace === 'browse' && browseScreen === 'page'
  const panel = usePanelResize(
    browser && !loading && !error && !collapsed && !activeDialog && !switching,
    viewportRef,
    devtoolsRef,
    report,
  )

  // 合并桌面宿主推送的浏览器导航、标题、加载态和前进后退能力变化
  useWire<ViewState>('view.changed', (value) => setPage((previous) => ({ ...previous, ...value })))
  useWire<{ open: boolean; viewId?: number }>('devtools.changed', ({ open, viewId }) => {
    setDevtoolsId(open ? viewId : undefined)
    if (open) setCollapsed(false)
  })

  // 起始页、书签库和工作区的加载/错误页没有 DevTools 占位区。
  useEffect(() => {
    if (devtoolsOpen && (!browser || loading || error))
      void invoke('devtools.toggle', { open: false }).catch(report)
  }, [devtoolsOpen, browser, loading, error])

  function toggleDevtools(open?: boolean) {
    void invoke('devtools.toggle', { open }).catch(report)
  }

  // 仅当位于浏览网页态且加载完成时，才以当前有效网址（优先规范化后的 bookmarkUrl）匹配收藏状态
  const bookmarkUrl =
    workspace === 'browse' && browseScreen === 'page' && !page.loading
      ? page.bookmarkUrl || page.url
      : ''
  const currentBookmark = bookmarkMatch?.url === bookmarkUrl ? bookmarkMatch?.item : undefined

  // 回到起始页时查询当前环境下最近一次打开的网页记录，用 current 标志防止卸载或切屏后陈旧写入
  useEffect(() => {
    if (!envId || workspace !== 'browse' || browseScreen !== 'home') return
    let current = true
    setRecent(undefined)
    void invoke<PageLink | undefined>('view.recent', { envId })
      .then((value) => {
        if (current) setRecent(value)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [envId, workspace, browseScreen])

  // 当页面稳定停留在 HTTP/HTTPS 地址或书签发生变更时，按 URL 哈希查询该页是否已被收藏
  useEffect(() => {
    if (!bookmarkUrl || !/^https?:\/\//.test(bookmarkUrl)) return
    let current = true
    void matchBookmark(bookmarkUrl)
      .then((item) => {
        if (current) setBookmarkMatch({ url: bookmarkUrl, item })
      })
      .catch(() => {
        if (current) setBookmarkMatch({ url: bookmarkUrl, item: null })
      })
    return () => {
      current = false
    }
  }, [bookmarkUrl, bookmarkRevision])

  const changeBookmarks = () => setBookmarkRevision((value) => value + 1)
  const beginBookmarkEdit = (item?: BookmarkEdit) => setBookmarkEditor({ item })

  /** 切换当前浏览网页的收藏状态（已收藏则移除，未收藏则以页面标题自动保存）。 */
  function toggleBookmark() {
    if (!bookmarkUrl || busy || activeDialog) return
    if (currentBookmark) {
      void bookmarkAction(async () => {
        await removeBookmark(currentBookmark.id)
        setBookmarkMatch({ url: bookmarkUrl, item: null })
        changeBookmarks()
      }, '已移除收藏')
      return
    }
    void bookmarkAction(async () => {
      const url = validURL(bookmarkUrl)
      const item = await saveBookmark({ url, name: bookmarkName(page.title ?? '', url) })
      setBookmarkMatch({ url, item })
      changeBookmarks()
    }, '已收藏到常用网站')
  }

  // 订阅实时策略命中列表、用户点击被屏蔽区域提示以及后台服务错误广播
  useWire<{ ids: string[] }>('policy.status', (value) => setHits(value.ids))
  useWire('matcher.blocked', () => {
    void message.info({ key: 'blocked', content: '此区域已被访问策略限制', duration: 1.8 })
  })
  useWire<{ message: string }>('service.error', (e) => report(e.message))

  /** 从起始页或常用网站库打开指定网址，并记住来源页以便点击浏览器主页按钮时原路返回。 */
  async function openAddress(input: string) {
    if (busy || activeDialog || !envId) return
    setSwitching(true)
    try {
      const url = validURL(input)
      await invoke('view.navigate', { url, envId, reuse: true })
      setReturnTo(browseScreen === 'library' ? 'library' : 'home')
      setBrowseScreen('page')
    } catch (e) {
      report(e)
    } finally {
      setSwitching(false)
    }
  }

  /** 清理预览与原生视口并切换回浏览工作区的起始页或常用网站库。 */
  async function showStart(screen: 'home' | 'library') {
    if (busy || activeDialog) return
    setSwitching(true)
    try {
      await stopPreview()
      if (devtoolsOpen) await invoke('devtools.toggle', { open: false })
      await hideView()
      if (workspace !== 'browse') await setWorkspace('browse')
      setSpace('browse')
      choose({})
      setCollapsed(false)
      setBrowseScreen(screen)
    } catch (e) {
      report(e)
    } finally {
      setSwitching(false)
    }
  }

  /**
   * 切换顶层工作区（browse / policies），可携带采集目标归属上下文。
   * 若是从「目标详情 -> 重新采集」进入且当前不在网页屏，会自动打开原目标所在网址。
   */
  async function switchTo(next: Workspace, where: Destination = {}) {
    if (busy || next === workspace) return
    setSwitching(true)
    try {
      await stopPreview()
      await hideView()
      await setWorkspace(next)
      setCollapsed(false)
      setSpace(next)
      choose(where)
      if (next === 'browse' && where.replace && browseScreen !== 'page') {
        const original = captureConflict(data, '', where)?.original
        if (original) {
          await invoke('view.navigate', { url: original, envId, reuse: true })
          setReturnTo(browseScreen)
          setBrowseScreen('page')
        }
      }
      void reload().catch(report)
    } catch (e) {
      report(e)
    } finally {
      setSwitching(false)
    }
  }

  if (loading || !envId || error)
    return (
      <main className="launch">
        <Logo />
        {loading ? (
          <Spin />
        ) : (
          <>
            <WifiOff />
            <h2>当前无法连接工作台</h2>
            <p>{error}</p>
            <div className="actions">
              <Button type="primary" disabled={signingOut} onClick={initialize}>
                重新连接
              </Button>
              <Button loading={signingOut} onClick={() => void perform(logout)}>
                退出登录
              </Button>
            </div>
          </>
        )}
      </main>
    )
  return (
    <StudioContext.Provider
      value={{
        workspace,
        envId,
        data,
        hits,
        destination: destination,
        reload,
        switchTo,
        busy,
        lock: setLocked,
        mode,
        showModal: setDialog,
        activeDialog,
      }}
    >
      <main className="studio">
        <Navigation
          name={name}
          signingOut={signingOut}
          logout={() => void perform(logout)}
          onHome={() => void showStart('home')}
        />
        {bookmarkEditor && (
          <BookmarkEditor
            item={bookmarkEditor.item}
            close={() => setBookmarkEditor(undefined)}
            changed={changeBookmarks}
          />
        )}
        {browser ? (
          <div
            className={
              'workspace' + (collapsed ? ' wide' : '') + (panel.dragging ? ' resizing' : '')
            }
            style={{ '--panel-width': panel.width + 'px' } as CSSProperties}
          >
            <Browser
              page={page}
              collapsed={collapsed}
              toggle={() => setCollapsed(!collapsed)}
              blocked={activeDialog || switching}
              devtools={{
                open: devtoolsOpen,
                disabled: panel.dragging,
                toggle: () => toggleDevtools(),
              }}
              viewportRef={viewportRef}
              dragging={panel.dragging}
              frozenImage={panel.images.page}
              start={{
                label: returnTo === 'library' ? '常用网站' : '起始页',
                open: () => void showStart(returnTo),
              }}
              bookmark={{
                saved: !!currentBookmark,
                unavailable: !bookmarkUrl || currentBookmark === undefined || activeDialog,
                pending: savingBookmark,
                toggle: toggleBookmark,
              }}
            />
            {!collapsed && (
              <div
                className="workspace-resizer"
                data-testid="workspace-resizer"
                {...panel.resizer}
              />
            )}
            <aside className="panel" hidden={collapsed}>
              <div className="panel-body" hidden={devtoolsOpen}>
                <Capture page={page} onDestination={choose} />
              </div>
              {devtoolsId !== undefined && (
                <DevToolsPane
                  key={devtoolsId}
                  viewId={devtoolsId}
                  blocked={activeDialog || switching || collapsed}
                  viewportRef={devtoolsRef}
                  dragging={panel.dragging}
                  frozenImage={panel.images.devtools}
                  close={() => toggleDevtools(false)}
                />
              )}
            </aside>
          </div>
        ) : workspace === 'browse' ? (
          browseScreen === 'library' ? (
            <BookmarkLibrary
              revision={bookmarkRevision}
              open={openAddress}
              edit={beginBookmarkEdit}
              back={() => setBrowseScreen('home')}
              filters={filters}
              setFilters={setFilters}
            />
          ) : (
            <StartPage
              revision={bookmarkRevision}
              open={openAddress}
              edit={beginBookmarkEdit}
              recent={recent}
              showAll={() => {
                setFilters({ page: 1, query: '', sort: 'recent' })
                setBrowseScreen('library')
              }}
            />
          )
        ) : (
          <Policies />
        )}
      </main>
    </StudioContext.Provider>
  )
}
