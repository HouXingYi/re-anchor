/**
 * 本文件职责：验证匹配失败原因翻译函数（reason）对目标重复、容器重复、遗漏与证据不足的精确区分。
 * 在界面/业务链路中的位置：src/features/capture/services/ 的单元测试，覆盖 preview.ts 诊断文案逻辑。
 */

import { describe, expect, it } from 'vitest'
import type { Evidence } from '../../../lib/contracts'
import { reason } from './preview'

const report: Evidence = {
  count: 0,
  decision: 'uncertain',
  documentEpoch: 'doc',
  contextRevision: 1,
  source: 'none',
  sdkVersion: '0.1.0',
}

describe('区分目标匹配失败的原因', () => {
  it('分别报告目标重复和容器重复', () => {
    expect(reason({ ...report, conflicts: [{ reasonCode: 'AMBIGUOUS' }] })).toContain(
      '有多个相似目标',
    )
    expect(reason({ ...report, reasonCode: 'AMBIGUOUS_REGION' })).toContain('有多个相似的页面区域')
  })

  it('按遗漏和证据不足分别提示，冲突列表本身不代表存在相似目标', () => {
    expect(reason({ ...report, conflicts: [{ reasonCode: 'TARGET_MISSING' }] })).toContain(
      '没有找到符合条件的目标',
    )
    expect(reason({ ...report, conflicts: [{ reasonCode: 'INSUFFICIENT_EVIDENCE' }] })).toContain(
      '当前证据不足',
    )
  })
})
