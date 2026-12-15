export function maskText(value: string, localHeading?: string) {
  // A local region title can also appear in free-form feedback. Strip it before truncation.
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
