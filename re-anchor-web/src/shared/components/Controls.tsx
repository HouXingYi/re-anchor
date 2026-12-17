/**
 * 本文件职责：提供跨模块复用的策略配置表单控件（屏蔽方式选择器 MaskField 与带实时测试的网址正则输入框 PatternField）。
 * 在界面/业务链路中的位置：位于 src/shared/components/，同时用于采集面板的保存去向配置和策略管理页的规则/目标编辑弹窗。
 */

import { useState } from 'react'
import { Input, Select } from 'antd'
import type { Mask } from '../../lib/contracts'
import { masks, testPattern } from '../utils/rules'

/**
 * 屏蔽方式下拉选择控件，附带当前选中模式的效果说明文案。
 *
 * @param props.value 当前选中的屏蔽方式（transparent / overlay / blur）
 * @param props.set 切换屏蔽方式时的回调
 */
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

/**
 * 完整网址正则表达式编辑与即时匹配验证控件。
 * 允许用户修改正则并粘贴任意测试网址（默认回填当前页或示例网址），实时反馈语法错误与匹配结果。
 *
 * @param props.value 当前网址正则表达式
 * @param props.set 正则内容变更回调
 * @param props.url 默认用于测试匹配的参考网址
 */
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
