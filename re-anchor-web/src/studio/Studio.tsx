import { useEffect, useState } from 'react'
import { App, Button, Spin } from 'antd'
import { WifiOff } from 'lucide-react'
import type { Workspace, Destination, Detail } from '../contracts'
import { StudioContext, useWire, useAction } from '../shared/hooks'
import { fault, hideView, invoke, setWorkspace, stopPreview } from '../bridge'
import { listenForMarks, type MarkRequest } from '../cases/saveCase'
import { CaseMarker } from '../cases/CaseMarker'
import { CaseLab } from '../cases/CaseLab'
import { Capture } from '../capture/Capture'
import { Policies } from '../policies/Policies'
import { TodoList } from '../healing/TodoList'
import { Repair } from '../healing/Repair'
import { validURL } from './navigation'
import { Browser, type ViewState } from './Browser'
import { useAgentMode } from './useAgentMode'
import { useEnvironments } from './useEnvironments'
import { Logo, Navigation } from './WorkspaceNav'
import { EnvironmentManager } from './EnvironmentManager'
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
  const [repair, setRepair] = useState<Detail>()
  const [managing, setManaging] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [activeDialog, setDialog] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [locked, setLocked] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [page, setPage] = useState<ViewState>({ url: '' })
  const [browseScreen, setBrowseScreen] = useState<BrowseScreen>('home')
  const [returnTo, setReturnTo] = useState<'home' | 'library'>('home')
  const [recent, setRecent] = useState<PageLink>()
  const [bookmarkEditor, setBookmarkEditor] = useState<{ item?: BookmarkEdit }>()
  const [bookmarkRevision, setBookmarkRevision] = useState(0)
  const [filters, setFilters] = useState<LibraryQuery>({ page: 1, query: '', sort: 'recent' })
  const [bookmarkMatch, setBookmarkMatch] = useState<{ url: string; item: Bookmark | null }>()
  const [hits, setHits] = useState<string[]>([])
  const mode = useAgentMode()
  const [marking, mark] = useState<MarkRequest>()
  useEffect(() => listenForMarks(mark), [])
  const busy = locked || switching || !!marking || signingOut
  const report = (error: unknown) => {
    void message.error(fault(error))
  }
  const { envs, env, data, load, reload, loading, error, initialize } = useEnvironments(
    (opened) => {
      setSpace('browse')
      setBrowseScreen(opened ? 'page' : 'home')
      setReturnTo('home')
      setRecent(undefined)
      if (!opened) setPage({ url: '' })
      setCollapsed(false)
      choose({})
      setRepair(undefined)
      setHits([])
    },
  )
  useWire<ViewState>('view.changed', (value) => setPage((previous) => ({ ...previous, ...value })))
  const bookmarkUrl =
    workspace === 'browse' && browseScreen === 'page' && !page.loading
      ? page.bookmarkUrl || page.url
      : ''
  const currentBookmark = bookmarkMatch?.url === bookmarkUrl ? bookmarkMatch?.item : undefined
  useEffect(() => {
    if (!env || workspace !== 'browse' || browseScreen !== 'home') return
    let current = true
    setRecent(undefined)
    void invoke<PageLink | undefined>('view.recent', { envId: env.id })
      .then((value) => {
        if (current) setRecent(value)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [env?.id, workspace, browseScreen])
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
      beginBookmarkEdit(currentBookmark)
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
  const [changed, notify] = useState(0)
  useWire('health.changed', () => notify((n) => n + 1))
  useEffect(() => {
    if (!changed) return
    const timer = setTimeout(() => void reload().catch(report), 360)
    return () => clearTimeout(timer)
  }, [changed, reload])
  async function selectEnvironment(id: string) {
    setSwitching(true)
    try {
      await load(id)
    } catch (e) {
      report(e)
    } finally {
      setSwitching(false)
    }
  }
  async function openAddress(input: string) {
    if (busy || activeDialog || !env) return
    setSwitching(true)
    try {
      const url = validURL(input)
      await invoke('view.navigate', { url, envId: env.id, reuse: true })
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
      setRepair(undefined)
      choose({})
      setCollapsed(false)
      setBrowseScreen(screen)
    } catch (e) {
      report(e)
    } finally {
      setSwitching(false)
    }
  }
  async function switchTo(next: Workspace, where: Destination = {}, detail?: Detail) {
    if (busy) return
    if (next === workspace && !detail && !repair) return
    setSwitching(true)
    try {
      await stopPreview()
      await hideView()
      await setWorkspace(next)
      setCollapsed(false)
      setSpace(next)
      choose(where)
      setRepair(detail)
      void reload().catch(report)
    } catch (e) {
      report(e)
    } finally {
      setSwitching(false)
    }
  }
  if (loading || !env || error)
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
  const browser =
    (workspace === 'browse' && browseScreen === 'page') || (workspace === 'healing' && !!repair)
  return (
    <StudioContext.Provider
      value={{
        workspace,
        env,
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
          queue={data.todos.length}
          envs={envs}
          onManage={() => setManaging(true)}
          onSelect={selectEnvironment}
          onSelecting={setSelecting}
          onHome={() => void showStart('home')}
        />
        {managing && (
          <EnvironmentManager close={() => setManaging(false)} envs={envs} refresh={load} />
        )}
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
              blocked={!!marking || activeDialog || switching || (selecting && collapsed)}
              start={
                workspace === 'browse'
                  ? {
                      label: returnTo === 'library' ? '常用网站' : '起始页',
                      open: () => void showStart(returnTo),
                    }
                  : undefined
              }
              bookmark={
                workspace === 'browse'
                  ? {
                      saved: !!currentBookmark,
                      unavailable: !bookmarkUrl || currentBookmark === undefined || activeDialog,
                      pending: savingBookmark,
                      toggle: toggleBookmark,
                    }
                  : undefined
              }
            />
            <aside className="panel" hidden={collapsed}>
              <div className="panel-body" key={env.id + workspace}>
                {repair ? (
                  <Repair target={repair} page={page} />
                ) : (
                  <Capture page={page} onDestination={choose} />
                )}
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
              key={env.id}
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
        ) : workspace === 'policies' ? (
          <Policies />
        ) : workspace === 'healing' ? (
          <TodoList />
        ) : (
          <CaseLab />
        )}
      </main>
      {marking && <CaseMarker request={marking} close={() => mark(undefined)} />}
    </StudioContext.Provider>
  )
}
