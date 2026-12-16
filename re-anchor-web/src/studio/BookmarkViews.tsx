import { useEffect, useState, type FormEvent } from 'react'
import { Button, Dropdown, Input, Pagination, Select, Spin } from 'antd'
import { ArrowLeft, ArrowRight, Clock3, Globe2, MoreHorizontal, Plus, Search } from 'lucide-react'
import { fault } from '../bridge'
import { useAction, useStudio } from '../shared/hooks'
import { Sheet } from '../shared/components'
import {
  bookmarkName,
  listBookmarks,
  removeBookmark,
  saveBookmark,
  type Bookmark,
  type BookmarkPage,
  type BookmarkSort,
  type PageLink,
} from './bookmarks'
import { defaultURL, validURL } from './navigation'

const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })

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

type Actions = {
  revision: number
  open: (url: string) => Promise<void>
  edit: (bookmark?: BookmarkEdit) => void
}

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

export type BookmarkEdit = Bookmark & { remove?: boolean }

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

export function StartPage({
  revision,
  open,
  edit,
  recent,
  showAll,
}: Actions & { recent?: PageLink; showAll: () => void }) {
  const [address, setAddress] = useState('')
  const { env, busy, activeDialog } = useStudio()
  const disabled = busy || activeDialog
  const state = useBookmarkPage(revision, 1, 4, '', 'recent')
  return (
    <section className="start-page" data-testid="start-page" aria-labelledby="start-title">
      <div className="start-content">
        <header className="start-heading">
          <p>浏览与采集</p>
          <h1 id="start-title">打开网页，开始采集</h1>
          <div>在当前浏览环境中打开网页，选择要屏蔽的元素。</div>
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
              <p className="bookmark-feedback">「{env.name}」还没有最近打开的网页。</p>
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
        <div className="start-example">
          <Button
            type="link"
            data-testid="start-fixture"
            disabled={disabled}
            onClick={() => void open(defaultURL)}
          >
            打开本地履约示例 <ArrowRight size={14} />
          </Button>
        </div>
      </div>
    </section>
  )
}

export type LibraryQuery = { page: number; query: string; sort: BookmarkSort }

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
