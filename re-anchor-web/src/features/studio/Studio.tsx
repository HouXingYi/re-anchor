/**
 * @file 工作台主容器，协调工作区、标签页的原生浏览态和独立采集会话。
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { App, Button, Spin } from 'antd'
import { WifiOff } from 'lucide-react'
import type { Workspace, Destination } from '../../lib/contracts'
import { StudioContext, useWire, useAction, type Controller } from '../../shared/hooks/useStudio'
import { Sheet } from '../../shared/components/Primitives'
import { captureConflict } from '../../shared/utils/rules'
import { fault, hideView, invoke, setWorkspace, stopPreview } from '../../lib/bridge'
import { Capture } from '../capture/Capture'
import { Policies } from '../policies/Policies'
import { validURL } from './services/navigation'
import { Browser } from './components/Browser'
import { BrowserTabs, type BrowserTab, type TabSnapshot } from './components/BrowserTabs'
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

type BrowseScreen = 'home' | 'library' | 'page'
type TabLocal = {
  screen?: BrowseScreen
  returnTo?: 'home' | 'library'
  destination?: Destination
  busy?: boolean
  pending?: boolean
  opening?: boolean
  hits?: string[]
  filters?: LibraryQuery
  captureVersion?: number
}

const emptyLocal: TabLocal = {}
const emptyDestination: Destination = {}
const emptyHits: string[] = []
const defaultFilters: LibraryQuery = { page: 1, query: '', sort: 'recent' }

function screenOf(tab?: BrowserTab, local: TabLocal = emptyLocal): BrowseScreen {
  if (local.screen === 'home' || local.screen === 'library') return local.screen
  return tab?.url ? 'page' : 'home'
}

/** 每个网页独立挂载采集会话；切换只改变 active，不改变其 React 实例。 */
function TabCapturePane({
  tab,
  local,
  controller,
  active,
  hidden,
  busy,
  update,
  showModal,
  activation,
}: {
  tab: BrowserTab
  local: TabLocal
  controller: Controller
  active: boolean
  hidden: boolean
  busy: boolean
  update: (id: string, patch: Partial<TabLocal>) => void
  showModal: (id: string, open: boolean) => void
  activation: number
}) {
  const id = tab.id
  const lock = useCallback(
    (value: boolean, pending = false) => update(id, { busy: value, pending }),
    [id, update],
  )
  const choose = useCallback(
    (destination: Destination) => update(id, { destination }),
    [id, update],
  )
  const modal = useCallback((open: boolean) => showModal(id, open), [id, showModal])
  return (
    <StudioContext.Provider
      value={{
        ...controller,
        tabId: id,
        tabActive: active && !tab.blocked,
        tabActivation: activation,
        destination: local.destination ?? emptyDestination,
        hits: local.hits ?? emptyHits,
        busy,
        lock,
        showModal: modal,
      }}
    >
      <div className="panel-body" data-tab-id={id} hidden={hidden}>
        {tab.blocked && (
          <section className="empty" role="status">
            <strong>访问受限</strong>
            <p>{tab.blocked}</p>
            <p>受限页面无法采集。检查访问策略后，可刷新重试。</p>
            <Button disabled={controller.busy} onClick={() => controller.switchTo('policies')}>
              管理访问策略
            </Button>
          </section>
        )}
        <div hidden={!!tab.blocked} style={tab.blocked ? undefined : { display: 'contents' }}>
          <Capture page={tab} onDestination={choose} />
        </div>
      </div>
    </StudioContext.Provider>
  )
}

export function Studio({ name, logout }: { name: string; logout: () => Promise<void> }) {
  const { message } = App.useApp()
  const { perform, pending: signingOut } = useAction()
  const { perform: bookmarkAction, pending: savingBookmark } = useAction()
  const [workspace, setSpace] = useState<Workspace>('browse')
  const [collapsed, setCollapsed] = useState(false)
  const [devtools, setDevtools] = useState<{ tabId: string; viewId: number; activation?: number }>()
  const viewportRef = useRef<HTMLDivElement>(null)
  const devtoolsRef = useRef<HTMLDivElement>(null)
  const [activeDialog, setDialog] = useState(false)
  const [switching, setSwitching] = useState(false)
  const switchingRef = useRef(false)
  const [snapshot, setSnapshot] = useState<TabSnapshot>({ tabs: [], activation: 0 })
  const tabsRef = useRef(snapshot)
  const tabsRevision = useRef(0)
  const [locals, setLocals] = useState<Record<string, TabLocal>>({})
  const localsRef = useRef(locals)
  const [closingTabId, setClosingTabId] = useState<string>()
  const closingRef = useRef<string>()
  const [recent, setRecent] = useState<PageLink>()
  const [bookmarkEditor, setBookmarkEditor] = useState<{ item?: BookmarkEdit }>()
  const [bookmarkRevision, setBookmarkRevision] = useState(0)
  const [bookmarkMatch, setBookmarkMatch] = useState<{ url: string; item: Bookmark | null }>()
  const mode = useAgentMode()
  const report = (error: unknown) => {
    void message.error(fault(error))
  }
  const { envId, data, reload, loading, error, initialize } = useWorkspace()

  // 同步更新 ref，避免连续快捷键和旧会话的清理回调读取过期标签。
  const updateLocal = useCallback((id: string, patch: Partial<TabLocal>) => {
    if (!tabsRef.current.tabs.some((tab) => tab.id === id)) return
    const previous = localsRef.current[id] ?? emptyLocal
    if (Object.entries(patch).every(([key, value]) => previous[key as keyof TabLocal] === value))
      return
    const next = { ...localsRef.current, [id]: { ...previous, ...patch } }
    localsRef.current = next
    setLocals(next)
  }, [])

  const applySnapshot = useCallback((value: TabSnapshot) => {
    tabsRevision.current++
    tabsRef.current = value
    setSnapshot(value)
    const ids = new Set(value.tabs.map((tab) => tab.id))
    const previous = localsRef.current
    if (Object.keys(previous).some((id) => !ids.has(id))) {
      const next = Object.fromEntries(Object.entries(previous).filter(([id]) => ids.has(id)))
      localsRef.current = next
      setLocals(next)
    }
    if (closingRef.current && !ids.has(closingRef.current)) {
      closingRef.current = undefined
      setClosingTabId(undefined)
    }
  }, [])

  useWire<TabSnapshot>('tabs.changed', applySnapshot)
  useEffect(() => {
    if (!envId) return
    let current = true
    const revision = tabsRevision.current
    void invoke<TabSnapshot>('tabs.list')
      .then((value) => {
        if (current && revision === tabsRevision.current) applySnapshot(value)
      })
      .catch(report)
    return () => {
      current = false
    }
  }, [envId, applySnapshot])

  const activeId = snapshot.activeId
  const activation = snapshot.activation
  const page = snapshot.tabs.find((tab) => tab.id === activeId)
  const local = (activeId && locals[activeId]) || emptyLocal
  const browseScreen = screenOf(page, local)
  const browser = workspace === 'browse' && browseScreen === 'page' && !!page
  const windowBusy = switching || signingOut
  const activeBusy = !!(windowBusy || local.busy || local.pending || local.opening)
  const busy =
    windowBusy ||
    snapshot.tabs.some((tab) => {
      const state = locals[tab.id]
      return state?.pending || state?.opening || (state?.busy && !tab.blocked)
    })
  const devtoolsId =
    devtools &&
    devtools.tabId === activeId &&
    (devtools.activation === undefined || devtools.activation === activation)
      ? devtools.viewId
      : undefined
  const devtoolsOpen = devtoolsId !== undefined
  const panel = usePanelResize(
    browser && !loading && !error && !collapsed && !activeDialog && !switching,
    viewportRef,
    devtoolsRef,
    report,
    activeId,
    activation,
  )

  useWire<{ open: boolean; viewId?: number; tabId?: string; activation?: number }>(
    'devtools.changed',
    ({ open, viewId, tabId, activation }) => {
      const owner = tabId ?? tabsRef.current.activeId
      if (open && viewId !== undefined && owner === tabsRef.current.activeId && owner) {
        if (activation !== undefined && activation !== tabsRef.current.activation) return
        setDevtools({ tabId: owner, viewId, activation })
        setCollapsed(false)
      } else if (!open) {
        setDevtools((old) =>
          old &&
          (!owner || old.tabId === owner) &&
          (activation === undefined ||
            old.activation === undefined ||
            old.activation === activation)
            ? undefined
            : old,
        )
      }
    },
  )
  useEffect(() => {
    if (devtoolsOpen && (!browser || loading || error))
      void invoke('devtools.toggle', { open: false, tabId: activeId, activation }).catch(report)
  }, [devtoolsOpen, browser, loading, error, activeId, activation])

  function toggleDevtools(open?: boolean) {
    void invoke('devtools.toggle', { open, tabId: activeId, activation }).catch(report)
  }

  const bookmarkUrl = browser && !page.loading && !page.blocked ? page.bookmarkUrl || page.url : ''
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
  }, [envId, workspace, browseScreen, activeId])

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
    if (!bookmarkUrl || activeBusy || activeDialog) return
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
      const item = await saveBookmark({ url, name: bookmarkName(page?.title ?? '', url) })
      setBookmarkMatch({ url, item })
      changeBookmarks()
    }, '已收藏到常用网站')
  }

  useWire<{ ids: string[]; tabId?: string; activation?: number }>('policy.status', (value) => {
    const current = tabsRef.current
    const id = value.tabId ?? current.activeId
    if (
      id &&
      id === current.activeId &&
      (value.activation === undefined || value.activation === current.activation)
    )
      updateLocal(id, { hits: value.ids })
  })
  useWire<{ tabId?: string; activation?: number }>('matcher.blocked', (value) => {
    const current = tabsRef.current
    if (
      (!value?.tabId || value.tabId === current.activeId) &&
      (value?.activation === undefined || value.activation === current.activation)
    )
      void message.info({ key: 'blocked', content: '此区域已被访问策略限制', duration: 1.8 })
  })
  useWire<{ message: string }>('service.error', (e) => report(e.message))

  async function transition(work: () => Promise<void>) {
    if (switchingRef.current) return false
    switchingRef.current = true
    setSwitching(true)
    try {
      await work()
      return true
    } catch (e) {
      report(e)
      return false
    } finally {
      switchingRef.current = false
      setSwitching(false)
    }
  }

  async function changeTabs(method: 'tabs.new' | 'tabs.select' | 'tabs.close', payload: object) {
    const revision = tabsRevision.current
    const result = await invoke<TabSnapshot>(method, payload)
    // 主进程事件更新过时无需再补写可能陈旧的 IPC 快照。
    if (revision === tabsRevision.current) applySnapshot(result)
  }

  const tabActionsDisabled =
    windowBusy || activeDialog || !!closingTabId || panel.dragging || !!local.pending

  function canChangeTabs() {
    const id = tabsRef.current.activeId
    return (
      workspace === 'browse' &&
      !switchingRef.current &&
      !signingOut &&
      !activeDialog &&
      !closingRef.current &&
      !panel.dragging &&
      !(id && localsRef.current[id]?.pending)
    )
  }

  function createTab() {
    if (canChangeTabs() && envId) void transition(() => changeTabs('tabs.new', { envId }))
  }

  function selectTab(id: string) {
    if (canChangeTabs() && tabsRef.current.activeId !== id)
      void transition(() => changeTabs('tabs.select', { id }))
  }

  function cancelClose() {
    closingRef.current = undefined
    setClosingTabId(undefined)
  }

  async function closeTab(id: string) {
    if (localsRef.current[id]?.pending) return
    const closed = await transition(() => changeTabs('tabs.close', { id }))
    if (closed && closingRef.current === id) cancelClose()
  }

  function requestClose(id: string) {
    if (!canChangeTabs() || localsRef.current[id]?.pending) return
    if (localsRef.current[id]?.busy) {
      closingRef.current = id
      setClosingTabId(id)
    } else void closeTab(id)
  }

  useWire<{ action: 'new' | 'close' | 'next' | 'previous' }>('tabs.shortcut', ({ action }) => {
    if (!canChangeTabs()) return
    if (action === 'new') return createTab()
    const { tabs, activeId } = tabsRef.current
    if (action === 'close') {
      if (activeId) requestClose(activeId)
      return
    }
    const index = tabs.findIndex((tab) => tab.id === activeId)
    if (index < 0 || tabs.length < 2) return
    const next = (index + (action === 'next' ? 1 : tabs.length - 1)) % tabs.length
    selectTab(tabs[next].id)
  })

  /** 从标签的起始页发起导航，网络加载期间可以继续操作其它标签。 */
  async function openAddress(input: string) {
    const id = activeId
    if (!id || !envId || activeBusy || activeDialog || localsRef.current[id]?.opening) return
    try {
      const url = validURL(input)
      updateLocal(id, { opening: true })
      await invoke('view.navigate', { url, envId, tabId: id, activation, reuse: true })
      updateLocal(id, { returnTo: browseScreen === 'library' ? 'library' : 'home', screen: 'page' })
    } catch (e) {
      if (tabsRef.current.tabs.some((tab) => tab.id === id)) report(e)
    } finally {
      updateLocal(id, { opening: false })
    }
  }

  /** 回到本标签的起始页或书签库，保留原生浏览历史供继续访问。 */
  async function showStart(screen: 'home' | 'library') {
    const id = activeId
    if (!id || activeBusy || activeDialog) return
    await transition(async () => {
      await stopPreview(id, activation)
      if (tabsRef.current.activeId !== id) return
      if (devtoolsOpen) await invoke('devtools.toggle', { open: false, tabId: id, activation })
      await invoke('view.bounds', {
        tabId: id,
        activation,
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        visible: false,
      })
      if (workspace !== 'browse') await setWorkspace('browse')
      setSpace('browse')
      setCollapsed(false)
      updateLocal(id, { destination: emptyDestination, screen })
    })
  }

  async function switchTo(next: Workspace, where: Destination = {}) {
    if (busy || activeDialog || next === workspace) return
    const id = activeId
    await transition(async () => {
      await stopPreview(id, activation)
      await hideView()
      await setWorkspace(next)
      setCollapsed(false)
      setSpace(next)
      if (id && !page?.blocked)
        updateLocal(id, {
          destination: where,
          ...(next === 'browse' && { captureVersion: (local.captureVersion ?? 0) + 1 }),
        })
      if (next === 'browse' && where.replace && browseScreen !== 'page') {
        const original = captureConflict(data, '', where)?.original
        if (original) {
          await invoke('view.navigate', {
            url: original,
            envId,
            reuse: true,
            tabId: id,
            activation: tabsRef.current.activation,
          })
          const target = id ?? tabsRef.current.activeId
          if (target) updateLocal(target, { returnTo: browseScreen, screen: 'page' })
        }
      }
      void reload().catch(report)
    })
  }

  const activeLock = useCallback(
    (value: boolean, pending = false) => {
      if (activeId) updateLocal(activeId, { busy: value, pending })
    },
    [activeId, updateLocal],
  )
  const showCaptureModal = useCallback((id: string, open: boolean) => {
    if (tabsRef.current.activeId === id) setDialog(open)
  }, [])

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

  const controller: Controller = {
    workspace,
    envId,
    data,
    hits: local.hits ?? emptyHits,
    destination:
      workspace === 'policies' && page?.blockedPolicyId
        ? { policyId: page.blockedPolicyId }
        : (local.destination ?? emptyDestination),
    reload,
    switchTo,
    busy,
    lock: activeLock,
    mode,
    showModal: setDialog,
    activeDialog,
  }
  const activeController: Controller = {
    ...controller,
    tabId: activeId,
    tabActive: browser,
    tabActivation: activation,
    busy: activeBusy,
  }
  const closing = snapshot.tabs.find((tab) => tab.id === closingTabId)
  const dirtyTabs = new Set(
    snapshot.tabs.filter((tab) => locals[tab.id]?.busy).map((tab) => tab.id),
  )
  const pendingTabs = new Set(
    snapshot.tabs.filter((tab) => locals[tab.id]?.pending).map((tab) => tab.id),
  )
  const displayTabs = snapshot.tabs.map((tab) => {
    const screen = screenOf(tab, locals[tab.id])
    return screen === 'page'
      ? tab
      : { ...tab, title: screen === 'library' ? '常用网站' : tab.url ? '起始页' : '新标签页' }
  })

  return (
    <StudioContext.Provider value={controller}>
      <main className={'studio' + (workspace === 'browse' ? ' has-tabs' : '')}>
        <Navigation
          name={name}
          signingOut={signingOut}
          logout={() => void perform(logout)}
          onHome={() => void showStart('home')}
          homeBusy={activeBusy}
          hasDraft={dirtyTabs.size > 0}
        />
        {workspace === 'browse' && (
          <BrowserTabs
            tabs={displayTabs}
            activeId={activeId}
            dirty={dirtyTabs}
            pending={pendingTabs}
            disabled={tabActionsDisabled}
            create={createTab}
            select={selectTab}
            close={requestClose}
          />
        )}
        {closing && (
          <Sheet title="关闭当前标签页？" close={cancelClose} locked={switching} width={420}>
            <p>
              「{closing.title || closing.url || '新标签页'}
              」还有未保存的采集内容。关闭将丢弃该标签的草稿和对话。
            </p>
            <div className="actions end">
              <Button disabled={switching} onClick={cancelClose}>
                取消
              </Button>
              <Button
                danger
                type="primary"
                loading={switching}
                disabled={pendingTabs.has(closing.id)}
                data-testid="tab-close-confirm"
                onClick={() => void closeTab(closing.id)}
              >
                关闭标签页
              </Button>
            </div>
          </Sheet>
        )}
        {bookmarkEditor && (
          <BookmarkEditor
            item={bookmarkEditor.item}
            close={() => setBookmarkEditor(undefined)}
            changed={changeBookmarks}
          />
        )}
        <div
          className={'workspace' + (collapsed ? ' wide' : '') + (panel.dragging ? ' resizing' : '')}
          style={{ '--panel-width': panel.width + 'px' } as CSSProperties}
          hidden={!browser}
        >
          {browser && (
            <StudioContext.Provider value={activeController}>
              <Browser
                key={page.id}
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
                  label: local.returnTo === 'library' ? '常用网站' : '起始页',
                  open: () => void showStart(local.returnTo ?? 'home'),
                }}
                bookmark={{
                  saved: !!currentBookmark,
                  unavailable: !bookmarkUrl || currentBookmark === undefined || activeDialog,
                  pending: savingBookmark,
                  toggle: toggleBookmark,
                }}
              />
            </StudioContext.Provider>
          )}
          {!collapsed && browser && (
            <div className="workspace-resizer" data-testid="workspace-resizer" {...panel.resizer} />
          )}
          <aside className="panel" hidden={collapsed}>
            {snapshot.tabs.map((tab) => {
              const tabLocal = locals[tab.id] ?? emptyLocal
              if (screenOf(tab, tabLocal) !== 'page') return null
              const active = browser && tab.id === activeId
              return (
                <TabCapturePane
                  key={tab.id + ':' + (tabLocal.captureVersion ?? 0)}
                  tab={tab}
                  local={tabLocal}
                  controller={controller}
                  active={active}
                  hidden={!active || devtoolsOpen}
                  busy={!!(windowBusy || tabLocal.busy || tabLocal.pending || tabLocal.opening)}
                  update={updateLocal}
                  showModal={showCaptureModal}
                  activation={activation}
                />
              )
            })}
            {devtoolsId !== undefined && browser && (
              <StudioContext.Provider value={activeController}>
                <DevToolsPane
                  key={devtoolsId}
                  viewId={devtoolsId}
                  blocked={activeDialog || switching || collapsed}
                  viewportRef={devtoolsRef}
                  dragging={panel.dragging}
                  frozenImage={panel.images.devtools}
                  close={() => toggleDevtools(false)}
                />
              </StudioContext.Provider>
            )}
          </aside>
        </div>
        {!browser && workspace === 'browse' && (
          <StudioContext.Provider value={activeController}>
            {browseScreen === 'library' ? (
              <BookmarkLibrary
                key={activeId}
                revision={bookmarkRevision}
                open={openAddress}
                edit={beginBookmarkEdit}
                back={() => activeId && updateLocal(activeId, { screen: 'home' })}
                filters={local.filters ?? defaultFilters}
                setFilters={(filters) => activeId && updateLocal(activeId, { filters })}
              />
            ) : (
              <StartPage
                key={activeId}
                revision={bookmarkRevision}
                open={openAddress}
                edit={beginBookmarkEdit}
                recent={recent}
                showAll={() =>
                  activeId && updateLocal(activeId, { filters: defaultFilters, screen: 'library' })
                }
              />
            )}
          </StudioContext.Provider>
        )}
        {workspace === 'policies' && <Policies />}
      </main>
    </StudioContext.Provider>
  )
}
