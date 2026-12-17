/**
 * 本文件职责：校验并规范化用户在起始页、书签编辑框或浏览器地址栏输入的网页 URL。
 * 在界面/业务链路中的位置：位于 src/features/studio/services/，作为内置浏览器跳转与收藏保存前的统一安全入口。
 */

/**
 * 校验并标准化目标网址。
 * 未填写协议时默认补全 https://，并拒绝非 HTTP/HTTPS 协议、携带用户名/密码凭据或超过 8192 字符的地址。
 *
 * @param input 用户输入的原始网址字符串
 * @returns 经过标准化的安全 URL（url.href）
 */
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
