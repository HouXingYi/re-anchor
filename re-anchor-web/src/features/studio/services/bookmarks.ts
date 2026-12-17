/**
 * 本文件职责：封装常用网站（书签）的分页检索、按 URL 哈希精确匹配、新增/编辑/删除 API 以及默认名称清洗逻辑。
 * 在界面/业务链路中的位置：位于 src/features/studio/services/，服务于 Studio 地址栏星标收藏、起始页与常用网站库。
 */

import { api } from '../../../lib/bridge'

/** 最近打开页面链接摘要。 */
export type PageLink = { url: string; title: string }

/** 已保存的常用网站书签实体。 */
export type Bookmark = { id: string; url: string; name: string; createdAt: string }

/** 书签分页查询返回结构。 */
export type BookmarkPage = { items: Bookmark[]; page: number; size: number; total: number }

/** 书签列表排序方式：recent 按最近收藏、name 按名称排序。 */
export type BookmarkSort = 'recent' | 'name'

/** 创建或编辑书签的请求载荷。 */
export type BookmarkInput = Pick<Bookmark, 'name' | 'url'>

/**
 * 分页查询常用网站书签列表。
 *
 * @param page 页码（从 1 开始）
 * @param size 每页条数
 * @param q 搜索关键字（匹配名称或网址）
 * @param sort 排序规则
 */
export function listBookmarks(page: number, size: number, q: string, sort: BookmarkSort) {
  const params = new URLSearchParams({ page: String(page), size: String(size), q, sort })
  // URLSearchParams 默认不编码星号，这里手动转为 %2A 以保持与服务端路由一致
  return api<BookmarkPage>('/bookmarks?' + params.toString().replaceAll('*', '%2A'))
}

/**
 * 按当前完整 URL 的 SHA-256 摘要查询是否已收藏，避免在路径中直接暴露完整网址和查询参数。
 *
 * @param url 待检查的完整网页地址
 * @returns 已收藏则返回对应书签实体，否则返回 null
 */
export async function matchBookmark(url: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url))
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  return (await api<{ bookmark: Bookmark | null }>('/bookmarks/matches/' + hash)).bookmark
}

/**
 * 新增或更新一条常用网站书签（传入 id 时走 PATCH 更新，否则走 POST 创建）。
 *
 * @param input 书签名称与地址
 * @param id 可选的既有书签 ID
 */
export function saveBookmark(input: BookmarkInput, id?: string) {
  return api<Bookmark>(
    id ? '/bookmarks/' + encodeURIComponent(id) : '/bookmarks',
    id ? 'PATCH' : 'POST',
    input,
  )
}

/**
 * 根据 ID 删除一条常用网站书签。
 *
 * @param id 待移除的书签 ID
 */
export function removeBookmark(id: string) {
  return api('/bookmarks/' + encodeURIComponent(id), 'DELETE')
}

/**
 * 清洗页面标题或用户填写的名称作为书签展示名。
 * 移除 ASCII/C1 控制字符，截断至 160 字符并剔除截断残留的孤立高代理项；若结果为空则回退为网站域名。
 *
 * @param title 原始页面标题或输入名称
 * @param url 书签对应的合法网址
 */
export function bookmarkName(title: string, url: string) {
  return (
    title
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
      .trim()
      .slice(0, 160)
      .replace(/[\uD800-\uDBFF]$/, '') || new URL(url).hostname
  )
}
