/**
 * 本文件职责：验证用户输入安全边界，包括网址协议/凭据校验（validURL）与外发文本脱敏截断（maskText）。
 * 在界面/业务链路中的位置：位于 src/tests/ 跨模块基础边界测试集，守卫浏览器导航与隐私脱敏模块。
 */

import { describe, expect, it } from 'vitest'

import { validURL } from '../features/studio/services/navigation'

import { maskText } from '../lib/privacy'

describe('输入边界', () => {
  it('拒绝浏览器内部协议与登录凭据', () => {
    expect(validURL('example.org')).toBe('https://example.org/')
    for (const value of [
      'file:///d:/x',
      'https://user:secret@example.org/',
      '',
      'javascript:alert(1)',
    ])
      expect(() => validURL(value)).toThrow()
  })
  it('向 AI 提交前过滤敏感文本并限制长度', () => {
    const value = maskText(
      'token=abcdef 12345678901 SO-2026-0518 密码:abcdef demo@example.org https://site/secret',
    )
    expect(value).not.toMatch(/abcdef|123456|SO-2026|@|https|secret/)
    expect(maskText('测'.repeat(800))).toHaveLength(512)
  })
})
