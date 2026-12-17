/**
 * 本文件职责：对可能包含敏感信息的自由文本进行前端脱敏和长度截断。
 * 在界面/业务链路中的位置：位于 src/lib/ 基础工具层，用于在提交诊断反馈或外发文本前保护用户隐私（网址、凭据、邮箱、业务编号与长数字）。
 */

/**
 * 对输入文本依次执行区域标题替换、网址/凭据/邮箱/业务编号/长数字脱敏，并限制最大长度为 512 字符。
 *
 * @param value 原始文本内容
 * @param localHeading 可选的当前页面局部区域标题，若提供则在截断前先替换为占位符
 * @returns 脱敏且长度受控的安全文本
 */
export function maskText(value: string, localHeading?: string) {
  // 局部区域标题可能直接出现在自由输入反馈中，需在截断前先行脱敏替换
  const heading = localHeading?.trim()
  const text = heading ? value.replaceAll(heading, '[区域标题]') : value
  return text
    .slice(0, 512)
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '[网址]')
    .replace(
      /(?:password|cookie|token|authorization|验证码|密码|口令|密钥|bearer)\s*[:：=]?\s*[^\s，。]*/gi,
      '[已隐藏]',
    )
    .replace(/[a-z0-9._%+-]+@[\w.-]+\.[a-z]{2,}/gi, '[邮箱]')
    .replace(/\b[a-z0-9]+(?:[-_][a-z0-9]+)*[-_]\d{3,}\b/gi, '[业务编号]')
    .replace(/\d{6,}/g, '[数字]')
    .slice(0, 512)
}
