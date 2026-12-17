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

type NetworkError = keyof typeof networkErrors

export type ModelReceipt = {
  provider?: 'kimi'
  attempted: boolean
  httpStatus?: number
  connectionRetries?: 1
  networkError?: NetworkError
  errorCode?: string
}

export function networkReason(value: unknown): NetworkError | undefined {
  return typeof value === 'string' && Object.hasOwn(networkErrors, value)
    ? (value as NetworkError)
    : undefined
}

// Explain the provider receipt, not just the status of the local proxy.
// Neither the provider response body nor exception text belongs in the UI.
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
