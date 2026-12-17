import { useEffect, useState } from 'react'
import { App, Button, Spin } from 'antd'
import { WifiOff } from 'lucide-react'
import type { Workspace, Destination } from '../contracts'
import { StudioContext, useWire, useAction } from '../shared/hooks'
import { captureConflict } from '../shared/rules'
import { fault, hideView, invoke, setWorkspace, stopPreview } from '../bridge'
import { Capture } from '../capture/Capture'
import { Policies } from '../policies/Policies'
import { validURL } from './navigation'
import { Browser, type ViewState } from './Browser'
import { useAgentMode } from './useAgentMode'
import { useWorkspace } from './useWorkspace'
import { Logo, Navigation } from './WorkspaceNav'
import {
  BookmarkEditor,
  BookmarkLibrary,
  StartPage,
  type BookmarkEdit,
  type LibraryQuery,
} from './BookmarkViews'
import {
  bookmarkName,
  matchBookmark,
  removeBookmark,
  saveBookmark,
  type Bookmark,
  type PageLink,
} from './bookmarks'

type BrowseScreen = 'home' | 'library' | 'page'

export function Studio({ name, logout }: { name: string; logout: () => Promise<void> }) {
  const { message } = App.useApp()
  const { perform, pending: signingOut } = useAction()
  const { perform: bookmarkAction, pending: savingBookmark } = useAction()
  const [workspace, setSpace] = useState<Workspace>('browse')
  const [destination, choose] = useState<Destination>({})
  const [collapsed, setCollapsed] = useState(false)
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
  const browseScreen = screen ?? (resumed ? 'page' : 'home')
  useWire<ViewState>('view.changed', (value) => setPage((previous) => ({ ...previous, ...value })))
  const bookmarkUrl =
    workspace === 'browse' && browseScreen === 'page' && !page.loading
      ? page.bookmarkUrl || page.url
      : ''
  const currentBookmark = bookmarkMatch?.url === bookmarkUrl ? bookmarkMatch?.item : undefined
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
  useWire<{ ids: string[] }>('policy.status', (value) => setHits(value.ids))
  useWire('matcher.blocked', () => {
    void message.info({ key: 'blocked', content: '此区域已被访问策略限制', duration: 1.8 })
  })
  useWire<{ message: string }>('service.error', (e) => report(e.message))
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

  async function showStart(screen: 'home' | 'library') {
    if (busy || activeDialog) return
    setSwitching(true)
    try {
      await stopPreview()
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
  const browser = workspace === 'browse' && browseScreen === 'page'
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
          <div className={'workspace' + (collapsed ? ' wide' : '')}>
            <Browser
              page={page}
              collapsed={collapsed}
              toggle={() => setCollapsed(!collapsed)}
              blocked={activeDialog || switching}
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
            <aside className="panel" hidden={collapsed}>
              <div className="panel-body">
                <Capture page={page} onDestination={choose} />
              </div>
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
