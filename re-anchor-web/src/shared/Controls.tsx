import { useState } from 'react'
import { Input, Select } from 'antd'
import type { Appearance, Mask } from '../contracts'
import { masks, appearances, testPattern } from './rules'

export function MaskField({ value, set }: { value: Mask; set: (mask: Mask) => void }) {
  return (
    <label className="field">
      屏蔽方式
      <Select
        aria-label="屏蔽方式"
        value={value}
        onChange={set}
        options={Object.entries(masks).map(([value, label]) => ({ value, label }))}
      />
      <small>
        {value === 'blur'
          ? '模糊显示，保留原有布局。'
          : value === 'overlay'
            ? '用遮罩盖住内容，并显示限制提示。'
            : '内容正常显示，点击和键盘操作受限。'}
      </small>
    </label>
  )
}
export function AppearanceField({
  value,
  set,
}: {
  value: Appearance
  set: (next: Appearance) => void
}) {
  return (
    <div className="field">
      <label className="field">
        什么时候应该出现？
        <Select
          aria-label="出现条件"
          value={value.kind}
          onChange={(kind) => set(kind === 'region' ? { kind, css: value.css || '' } : { kind })}
          options={Object.entries(appearances).map(([value, label]) => ({ value, label }))}
        />
      </label>
      {value.kind === 'region' && (
        <Input
          aria-label="出现条件 CSS"
          maxLength={2048}
          placeholder="上级区域 CSS，例如 .dialog"
          className="code"
          value={value.css}
          onChange={(e) => set({ ...value, css: e.target.value })}
        />
      )}
      <small>{value.reason || '只决定是否统计命中率，不影响实时屏蔽。'}</small>
    </div>
  )
}

export function PatternField({
  value,
  set,
  url,
}: {
  value: string
  set: (pattern: string) => void
  url: string
}) {
  const [test, setTest] = useState<string>()
  const example = test ?? url
  const status = testPattern(value, example)
  return (
    <div className="field">
      <label className="field">
        完整网址正则
        <Input.TextArea
          aria-label="完整网址正则"
          value={value}
          spellCheck={false}
          onChange={(e) => set(e.target.value)}
          autoSize={{ minRows: 2, maxRows: 6 }}
          className="code"
        />
      </label>
      <Input
        aria-label="测试网址"
        placeholder="粘贴完整网址测试匹配"
        value={example}
        onChange={(e) => setTest(e.target.value)}
      />
      <small
        className={status.error ? 'bad' : !example ? 'muted' : status.matches ? 'good' : 'warn'}
      >
        {status.error ||
          (!example
            ? '包含参数与 # 后的路由。'
            : status.matches
              ? '✓ 这个网址能匹配'
              : '这个网址不会应用这条规则')}
      </small>
    </div>
  )
}
