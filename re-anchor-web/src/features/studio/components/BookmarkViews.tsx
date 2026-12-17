/**
 * 本文件职责：实现「浏览与采集」工作区的起始页（StartPage）、常用网站分页库（BookmarkLibrary）与书签增删改弹窗（BookmarkEditor）。
 * 在界面/业务链路中的位置：位于 src/features/studio/components/，在用户尚未打开网页或从浏览器返回主页/书签库时由 Studio 渲染。
 */

import { useEffect, useState, type FormEvent } from 'react'
import { Button, Dropdown, Input, Pagination, Select, Spin } from 'antd'
import { ArrowLeft, ArrowRight, Clock3, Globe2, MoreHorizontal, Plus, Search } from 'lucide-react'
import { fault } from '../../../lib/bridge'
import { useAction, useStudio } from '../../../shared/hooks/useStudio'
import { Sheet } from '../../../shared/components/Primitives'
import {
  bookmarkName,
  listBookmarks,
  removeBookmark,
  saveBookmark,
  type Bookmark,
  type BookmarkPage,
  type BookmarkSort,
  type PageLink,
} from '../services/bookmarks'
import { validURL } from '../services/navigation'

/** 收藏日期的中文本地化格式化器。 */
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })

/**
 * 拉取书签分页数据的内部 Hook，内置搜索防抖（180ms）、过期请求丢弃与手动重试能力。
 *
 * @param revision 外部书签变更版本号，变化时触发重新查询
 * @param page 当前页码
 * @param size 每页条数
 * @param q 搜索关键词
 * @param sort 排序方式
 */
function useBookmarkPage(
  revision: number,
  page: number,
  size: number,
  q: string,
  sort: BookmarkSort,
) {
  const [listing, setListing] = useState<BookmarkPage>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)
  // 当关键词非空时延迟 180ms 防抖请求；并在依赖更新或组件卸载时通过 active 标记丢弃陈旧响应
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    const timer = setTimeout(
      () => {
        void listBookmarks(page, size, q.trim(), sort)
          .then((result) => {
            if (active) setListing(result)
          })
          .catch((reason) => {
            if (active) setError(fault(reason))
          })
          .finally(() => {
            if (active) setLoading(false)
          })
      },
      q ? 180 : 0,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [revision, page, size, q, sort, retry])
  return { listing, error, loading, retry: () => setRetry((value) => value + 1) }
}

/** 起始页与常用网站库共享的动作回调契约。 */
type Actions = {
  revision: number
  open: (url: string) => Promise<void>
  edit: (bookmark?: BookmarkEdit) => void
}

/** 单个书签条目的「更多操作」下拉菜单（编辑收藏 / 移除收藏）。 */
function BookmarkActions({ item, edit }: { item: Bookmark; edit: Actions['edit'] }) {
  const { busy, activeDialog } = useStudio()
  return (
    <Dropdown
      trigger={['click']}
      menu={{
        items: [
          { key: 'edit', label: '编辑收藏' },
          { key: 'remove', label: '移除收藏', danger: true },
        ],
        onClick: ({ key }) => {
          if (key === 'edit') edit(item)
          else edit({ ...item, remove: true })
        },
      }}
    >
      <Button
        type="text"
        aria-label={'管理 ' + item.name}
        title="管理收藏"
        disabled={busy || activeDialog}
        icon={<MoreHorizontal size={17} />}
      />
    </Dropdown>
  )
}

/** 传给 BookmarkEditor 的编辑目标；remove 为 true 时直接进入删除二次确认视图。 */
export type BookmarkEdit = Bookmark & { remove?: boolean }

/** 单个书签渲染项：支持起始页的紧凑磁贴模式（full=false）与书签库的完整表格行模式（full=true）。 */
function BookmarkItem({
  item,
  open,
  edit,
  full = false,
}: Pick<Actions, 'open' | 'edit'> & { item: Bookmark; full?: boolean }) {
  const { busy, activeDialog } = useStudio()
  const host = new URL(item.url).hostname.replace(/^www\./, '')
  return (
    <li className={full ? 'bookmark-row' : 'bookmark-tile'}>
      <button
        className="bookmark-link"
        type="button"
        disabled={busy || activeDialog}
        onClick={() => void open(item.url)}
      >
        <span className="bookmark-icon" aria-hidden="true">
          <Globe2 size={16} />
        </span>
        <span className="bookmark-text">
          <strong>{item.name}</strong>
          <small title={item.url}>{full ? item.url : host}</small>
        </span>
      </button>
      {full && <time dateTime={item.createdAt}>{date.format(new Date(item.createdAt))}</time>}
      <BookmarkActions item={item} edit={edit} />
    </li>
  )
}

/** 统一展示书签查询的错误重试、加载中或空数据提示状态。 */
function BookmarkFeedback({
  state,
  empty,
}: {
  state: ReturnType<typeof useBookmarkPage>
  empty: string
}) {
  if (state.error)
    return (
      <div className="bookmark-feedback" role="alert">
        {state.error}{' '}
        <Button type="link" onClick={state.retry}>
          重试
        </Button>
      </div>
    )
  if (state.loading)
    return (
      <div className="bookmark-feedback">
        <Spin size="small" />
      </div>
    )
  if (!state.listing?.items.length) return <p className="bookmark-feedback">{empty}</p>
  return null
}

/**
 * 工作台起始页组件。
 * 提供直接粘贴网址打开、一键继续上次浏览页面以及最近 4 个常用网站快捷入口。
 *
 * @param props.revision 书签变更版本号
 * @param props.open 打开目标网页并进入浏览器采集视图的回调
 * @param props.edit 打开添加/编辑/移除书签弹窗的回调
 * @param props.recent 最近一次打开的网页信息（无记录时为空）
 * @param props.showAll 跳转到完整常用网站库的回调
 */
export function StartPage({
  revision,
  open,
  edit,
  recent,
  showAll,
}: Actions & { recent?: PageLink; showAll: () => void }) {
  const [address, setAddress] = useState('')
  const { busy, activeDialog } = useStudio()
  const disabled = busy || activeDialog
  const state = useBookmarkPage(revision, 1, 4, '', 'recent')
  return (
    <section className="start-page" data-testid="start-page" aria-labelledby="start-title">
      <div className="start-content">
        <header className="start-heading">
          <p>浏览与采集</p>
          <h1 id="start-title">打开网页，开始采集</h1>
        </header>
        <div className="start-card">
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (!disabled) void open(address)
            }}
          >
            <label htmlFor="start-address">网页地址</label>
            <div className="start-address">
              <Input
                id="start-address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="粘贴网址，例如 https://example.com"
                disabled={disabled}
              />
              <Button
                type="primary"
                htmlType="submit"
                disabled={disabled || !address.trim()}
                icon={<ArrowRight size={16} />}
              >
                打开网页
              </Button>
            </div>
          </form>
          <section className="start-section">
            <h2>继续上次浏览</h2>
            {recent ? (
              <button
                className="bookmark-link recent-link"
                type="button"
                disabled={disabled}
                data-testid="start-recent"
                onClick={() => void open(recent.url)}
              >
                <span className="bookmark-icon" aria-hidden="true">
                  <Clock3 size={16} />
                </span>
                <span className="bookmark-text">
                  <strong>{bookmarkName(recent.title, recent.url)}</strong>
                  <small title={recent.url}>{recent.url}</small>
                </span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            ) : (
              <p className="bookmark-feedback">还没有最近打开的网页。</p>
            )}
          </section>
          <section className="start-section">
            <div className="bookmark-heading">
              <h2>常用网站 {state.listing && <small>共 {state.listing.total} 个</small>}</h2>
              <div className="bookmark-actions">
                <Button
                  size="small"
                  type="default"
                  icon={<Plus size={14} />}
                  disabled={disabled}
                  onClick={() => edit()}
                >
                  添加网址
                </Button>
                <Button
                  size="small"
                  type="link"
                  disabled={disabled}
                  data-testid="all-bookmarks"
                  onClick={showAll}
                >
                  查看全部 <ArrowRight size={14} />
                </Button>
              </div>
            </div>
            <BookmarkFeedback state={state} empty="打开网页后，点击地址栏旁的星标即可收藏。" />
            {!state.error && !!state.listing?.items.length && (
              <ul className="bookmark-tiles" aria-label="最近收藏">
                {state.listing.items.map((item) => (
                  <BookmarkItem key={item.id} item={item} open={open} edit={edit} />
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </section>
  )
}

/** 常用网站库的筛选与分页查询状态（由 Studio 提升保存以便返回时恢复位置）。 */
export type LibraryQuery = { page: number; query: string; sort: BookmarkSort }

/**
 * 常用网站完整管理列表页，支持关键字搜索、按时间/名称排序、分页浏览与增删改操作。
 *
 * @param props.revision 书签变更版本号
 * @param props.open 打开目标网页的回调
 * @param props.edit 打开添加/编辑/移除弹窗的回调
 * @param props.back 返回起始页回调
 * @param props.filters 当前分页、搜索与排序条件
 * @param props.setFilters 更新查询条件回调
 */
export function BookmarkLibrary({
  revision,
  open,
  edit,
  back,
  filters,
  setFilters,
}: Actions & {
  back: () => void
  filters: LibraryQuery
  setFilters: (value: LibraryQuery) => void
}) {
  const { busy, activeDialog } = useStudio()
  const { page, query, sort } = filters
  const state = useBookmarkPage(revision, page, 8, query, sort)
  const disabled = busy || activeDialog
  return (
    <section
      className="bookmark-library"
      aria-labelledby="bookmark-title"
      data-testid="bookmark-library"
    >
      <div className="library-content">
        <Button
          type="text"
          icon={<ArrowLeft size={16} />}
          data-testid="bookmark-library-home"
          onClick={back}
          disabled={disabled}
        >
          起始页
        </Button>
        <header className="library-heading">
          <div>
            <h1 id="bookmark-title">常用网站</h1>
            {state.listing && (
              <p>
                {query ? '找到 ' : '已收藏 '}
                {state.listing.total} 个网址
              </p>
            )}
          </div>
          <Button
            type="primary"
            icon={<Plus size={16} />}
            onClick={() => edit()}
            disabled={disabled}
          >
            添加网址
          </Button>
        </header>
        <div className="start-card">
          <div className="bookmark-filters">
            <Input
              prefix={<Search size={16} />}
              placeholder="搜索名称或网址"
              aria-label="搜索名称或网址"
              value={query}
              maxLength={160}
              disabled={disabled}
              onChange={(e) => setFilters({ ...filters, query: e.target.value, page: 1 })}
              allowClear
            />
            <Select<BookmarkSort>
              aria-label="收藏排序"
              value={sort}
              options={[
                { value: 'recent', label: '最近收藏' },
                { value: 'name', label: '按名称' },
              ]}
              onChange={(value) => setFilters({ ...filters, sort: value, page: 1 })}
              disabled={disabled}
            />
          </div>
          <BookmarkFeedback
            state={state}
            empty={query ? '没有符合搜索条件的网址。' : '还没有收藏网址。'}
          />
          {!state.error && !!state.listing?.items.length && (
            <>
              <div className="bookmark-table-heading">
                <span>名称和网址</span>
                <span>收藏日期</span>
              </div>
              <ul className="bookmark-rows" aria-label="收藏列表" aria-busy={state.loading}>
                {state.listing.items.map((item) => (
                  <BookmarkItem key={item.id} item={item} open={open} edit={edit} full />
                ))}
              </ul>
              <Pagination
                className="bookmark-pagination"
                current={state.listing.page}
                total={state.listing.total}
                pageSize={state.listing.size}
                showSizeChanger={false}
                showTotal={(total, [start, end]) => `第 ${start}–${end} 项，共 ${total} 项`}
                disabled={state.loading || disabled}
                onChange={(next) => setFilters({ ...filters, page: next })}
              />
            </>
          )}
        </div>
      </div>
    </section>
  )
}

/**
 * 常用网站新增、编辑与移除二次确认弹窗组件。
 * 借助 Sheet 组件自动在弹出前隐藏原生浏览器视图，防止模态框被遮挡。
 *
 * @param props.item 待编辑或移除的书签（未传表示新增）
 * @param props.close 关闭弹窗回调
 * @param props.changed 增删改成功后通知上层刷新书签列表与星标状态
 */
export function BookmarkEditor({
  item,
  close,
  changed,
}: {
  item?: BookmarkEdit
  close: () => void
  changed: () => void
}) {
  const { pending, perform } = useAction()
  const [name, setName] = useState(item?.name ?? '')
  const [address, setAddress] = useState(item?.url ?? '')
  const [confirm, setConfirm] = useState(!!item?.remove)

  /** 校验网址合法性并提交新建或修改书签请求。 */
  function save(event: FormEvent) {
    event.preventDefault()
    void perform(
      async () => {
        const url = validURL(address)
        await saveBookmark({ name: bookmarkName(name, url), url }, item?.id)
        changed()
        close()
      },
      item ? '已更新收藏' : '已添加到常用网站',
    )
  }
  return (
    <Sheet
      title={confirm ? '移除收藏？' : item ? '编辑收藏' : '添加常用网站'}
      close={close}
      locked={pending}
      width={440}
    >
      {confirm && item ? (
        <>
          <p className="bookmark-confirm">{item.name}</p>
          <div className="actions end">
            <Button disabled={pending} onClick={item.remove ? close : () => setConfirm(false)}>
              取消
            </Button>
            <Button
              danger
              type="primary"
              loading={pending}
              onClick={() =>
                void perform(async () => {
                  await removeBookmark(item.id)
                  changed()
                  close()
                }, '已移除收藏')
              }
            >
              移除收藏
            </Button>
          </div>
        </>
      ) : (
        <form className="bookmark-editor" onSubmit={save}>
          <label>
            名称 <small>选填</small>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={160}
              disabled={pending}
              placeholder="留空时使用网站域名"
            />
          </label>
          <label>
            网页地址
            <Input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              maxLength={8192}
              disabled={pending}
              placeholder="https://example.com"
            />
          </label>
          <div className="bookmark-editor-actions">
            {item && (
              <Button type="text" danger disabled={pending} onClick={() => setConfirm(true)}>
                移除收藏
              </Button>
            )}
            <div className="actions end">
              <Button disabled={pending} onClick={close}>
                取消
              </Button>
              <Button type="primary" htmlType="submit" loading={pending} disabled={!address.trim()}>
                保存
              </Button>
            </div>
          </div>
        </form>
      )}
    </Sheet>
  )
}
