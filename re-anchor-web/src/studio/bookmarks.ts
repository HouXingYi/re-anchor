import { api } from '../bridge'

export type PageLink = { url: string; title: string }
export type Bookmark = { id: string; url: string; name: string; createdAt: string }
export type BookmarkPage = { items: Bookmark[]; page: number; size: number; total: number }
export type BookmarkSort = 'recent' | 'name'
export type BookmarkInput = Pick<Bookmark, 'name' | 'url'>

export function listBookmarks(page: number, size: number, q: string, sort: BookmarkSort) {
  const params = new URLSearchParams({ page: String(page), size: String(size), q, sort })
  return api<BookmarkPage>('/bookmarks?' + params.toString().replaceAll('*', '%2A'))
}

export async function matchBookmark(url: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url))
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  return (await api<{ bookmark: Bookmark | null }>('/bookmarks/matches/' + hash)).bookmark
}

export function saveBookmark(input: BookmarkInput, id?: string) {
  return api<Bookmark>(
    id ? '/bookmarks/' + encodeURIComponent(id) : '/bookmarks',
    id ? 'PATCH' : 'POST',
    input,
  )
}

export function removeBookmark(id: string) {
  return api('/bookmarks/' + encodeURIComponent(id), 'DELETE')
}

export function bookmarkName(title: string, url: string) {
  return (
    title
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
      .trim()
      .slice(0, 160)
      .replace(/[\uD800-\uDBFF]$/, '') || new URL(url).hostname
  )
}
