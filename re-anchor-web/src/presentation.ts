const phrases: Record<string, string> = {
  direct: '直接匹配',
  local: '相似匹配',
  none: '未匹配',
  matched: '命中',
  empty: '空集合',
  uncertain: '存在歧义',
  mismatch: '不匹配',
  waiting: '等待目标',
  unavailable: '无法读取',
  TARGET_MISSING: '未找到目标',
  OBJECT_MISSING: '指定对象不存在',
  AMBIGUOUS: '多个候选难以区分',
  AMBIGUOUS_REGION: '无法唯一确定区域',
  INVALID_SELECTOR: 'CSS 无效',
  ROOT_UNAVAILABLE: '无法进入目标文档',
}
export const label = (value?: string) => (value ? phrases[value] || value : '—')
