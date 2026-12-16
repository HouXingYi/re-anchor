export const defaultURL = 'http://127.0.0.1:4173/'
export function validURL(input: string) {
  const value = input.trim()
  if (!value) throw Error('请填写网址')
  const url = new URL(value.includes('://') ? value : 'https://' + value)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.password ||
    url.username ||
    url.href.length > 8192
  )
    throw Error('仅支持不含登录凭据的 HTTP 或 HTTPS 网址')
  return url.href
}
