export const scopeLabels = { one: '单个元素', onePerUnit: '每行一个', many: '多个元素' }

export const riskLabels = { read: '浏览', possibleWrite: '可能提交', unknown: '影响待核' }
const statuses: Record<string, string> = {
  RUNNING: '运行中',
  PAUSED: '已暂停',
  CANCELLED: '已终止',
  FAILED: '未通过',
  SUCCEEDED: '已通过',
  REVIEWED: '已人工复核',
  OUTCOME_UNKNOWN: '结果待核实',
  PENDING: '等待执行',
  INTERRUPTED: '执行中断',
  VERIFIED: '已核验',
  SENT: '已发送',
  DISPATCH_INTENT: '待执行',
  matched: '匹配成功',
  waiting: '等待目标出现',
  empty: '符合空集合',
  mismatch: '匹配异常',
  uncertain: '证据不足',
  unavailable: '页面不可用',
  syntax: 'CSS 语法错误',
  direct: '直接匹配',
  local: 'L1 自适应',
  AUTH_EXPIRED: '登录已过期，请回到浏览区登录',
  GRANT_STALE: '路径已变更，请重新授权',
  ROOT_UNAVAILABLE: '无法进入页面边界',
  OBJECT_MISSING: '指定对象不存在',
  SCOPE_UNRESOLVED: '无法确定安全的采集区域',
  COVERAGE_UNPROVEN: '缺少完整覆盖的证据',
  AMBIGUOUS: '发现多个可能的目标',
  AI_UNAVAILABLE: 'AI 不可用，请手动调整',
  AMBIGUOUS_TARGET: '当前证据不能唯一识别此目标',
  SENSITIVE_CONTROL: '敏感控件已跳过',
  SENSITIVE_VALUE: '输入含敏感内容',
  CAPTURE_FAILED: '无法采集',
  STEP_NOT_FOUND: '前置对象不存在',
  REGION_UNAVAILABLE: '局部区域不可用',
  INSUFFICIENT_EVIDENCE: '目标证据不足',
  TARGET_MISSING: '缺少目标控件',
  IDENTITY_UNPROVEN: '对象身份无法确认',
  UNVERIFIED_ACTION: '尚未核实操作结果',
  CLIENT_DISCONNECTED: '客户端已断开',
  INVALID_SELECTOR: '选择器语法无效',
  WAITING_REPLAY: '等待进入回放区',
  CONTROL_BUSY: '其他任务正在执行',
  none: '未匹配',
}

export function label(status?: string) {
  return status ? statuses[status] || status : '—'
}

export function time(value?: string | number) {
  if (!value || Number.isNaN(+new Date(value))) return '—'
  return new Date(value).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}
