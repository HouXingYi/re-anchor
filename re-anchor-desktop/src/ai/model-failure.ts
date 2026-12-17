/**
 * @file 模型服务失败回执解释模块（Electron 主进程纯逻辑）。
 *
 * 【本文件职责】
 * 将服务端经 `X-RA-Trace` 响应头返回的脱敏模型调用回执（`ModelReceipt`）与业务错误码翻译为
 * 面向用户的中文故障说明，区分真实上游网络故障、密钥/额度/HTTP 状态码错误与本地校验失败，
 * 同时确保绝不向 UI 泄露原始供应商响应体或内部异常堆栈。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（纯函数，可直接由单元测试引用）。
 * - 上游调用方：`shared/common.ts`（`api('/analyze')` 失败分支调用 `modelFailure()`）、`ai/analysis-diagnostics.ts`（使用 `networkReason()` 与 `ModelReceipt` 类型）。
 * - 下游依赖：无外部依赖。
 */

/** 允许出现在模型回执中的上游网络故障枚举及其面向用户的中文说明。 */
const networkErrors = {
  connect_timeout: '连接超时，请检查网络或代理',
  connect: '连接失败，请检查网络或代理',
  tls: '证书验证或加密连接失败，请检查代理和系统时间',
  proxy: '代理连接失败，请检查代理设置',
  dns: '域名解析失败，请检查网络设置',
  read_timeout: '响应超时，无法确认这次分析是否完成',
  read: '接收回复时连接中断，无法确认这次分析是否完成',
  write: '发送请求时连接中断',
  protocol: '返回的网络响应不完整',
  pool_timeout: '连接繁忙，请稍后再试',
  other: '没有返回响应，请检查网络或代理',
}

/** 合法的上游网络故障码联合类型。 */
type NetworkError = keyof typeof networkErrors

/** 从 `X-RA-Trace` 解码并白名单清洗后的模型调用元数据回执。 */
export type ModelReceipt = {
  provider?: 'kimi'
  attempted: boolean
  httpStatus?: number
  connectionRetries?: 1
  networkError?: NetworkError
  errorCode?: string
}

/**
 * 校验未知输入是否为白名单内合法的网络错误码，防止将原始异常或敏感字符串带入回执。
 * @param value 解码自回执头的原始字段值。
 * @returns 合法的 `NetworkError` 枚举值；不匹配则返回 `undefined`。
 */
export function networkReason(value: unknown): NetworkError | undefined {
  return typeof value === 'string' && Object.hasOwn(networkErrors, value)
    ? (value as NetworkError)
    : undefined
}

/**
 * 依据上游供应商调用回执与业务错误码生成可读中文故障说明。
 * 只解释结构化回执而不回显供应商响应正文或原始异常文本。
 *
 * @param call 解码清洗后的模型调用回执（可为 `undefined`）。
 * @param code 业务服务响应体中的备选错误码（当回执缺少 `errorCode` 时兜底）。
 * @returns 面向用户的故障文案；若无法归类则返回 `undefined` 交由上层使用通用提示。
 */
export function modelFailure(call: ModelReceipt | undefined, code?: string) {
  const model = call?.provider === 'kimi' ? 'Kimi' : '模型服务'
  const status = call?.httpStatus
  switch (call?.errorCode ?? code) {
    case 'PROVIDER_NETWORK': {
      const detail = networkErrors[call?.networkError ?? 'other']
      return model + ' ' + detail + (call?.connectionRetries ? '（已重连一次）' : '') + '。'
    }
    case 'PROVIDER_HTTP':
      if (status === 401 || status === 403)
        return model + ' 拒绝访问，请检查密钥和模型权限（HTTP ' + status + '）。'
      if (status === 429) return model + ' 限制了本次调用，请稍后再试或检查额度（HTTP 429）。'
      if (status === 413) return model + ' 收到的页面信息过大（HTTP 413）。'
      if (status && status >= 500) return model + ' 暂时无法处理请求（HTTP ' + status + '）。'
      return model + ' 拒绝了这次请求' + (status ? '（HTTP ' + status + '）' : '') + '。'
    case 'PROVIDER_OUTPUT':
      return model + ' 的回复格式不符合要求，无法应用。'
    case 'AI_TIMEOUT':
      return '等待 ' + model + ' 的回复超时。'
    case 'AI_DISABLED':
      return '模型未启用，请检查服务端密钥配置。'
    case 'INVALID_INPUT':
      return '本次请求未通过本地检查，尚未发送给模型。'
    case 'INVALID_EVIDENCE':
      return call?.attempted ? model + ' 的建议未通过本地检查。' : '页面信息未通过本地检查。'
    case 'AI_UNAVAILABLE':
      return 'AI 分析服务没有正常响应，请检查服务是否已启动。'
  }
}
