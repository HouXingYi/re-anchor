/**
 * 本文件职责：提供采集配置表单中的可折叠子设置区块（用于「生效网址」与「高级配置」），展开时仅平滑滚动设置容器本身。
 * 在界面/业务链路中的位置：位于 src/features/capture/components/，被 DestinationForm 与 Options 复用。
 */

import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

type Props = {
  label: string
  value: string
  hint?: string
  testId: string
  children: ReactNode
}

/**
 * 采集面板折叠详情行组件。
 * 当用户展开且底部内容超出滚动容器可视区时，只微调 `.cap-settings` 内部滚动条，避免牵动 AI 输入框或外层页面位置。
 *
 * @param props.label 左侧字段名
 * @param props.value 折叠态摘要文案
 * @param props.hint 悬停完整提示（缺省回退为 value）
 * @param props.testId 自动化测试锚点
 * @param props.children 展开后的详细配置控件
 */
export function SettingDetails({ label, value, hint, testId, children }: Props) {
  return (
    <details
      className="cap-details"
      onToggle={(event) => {
        const section = event.currentTarget
        if (!section.open) return
        // 仅滚动设置区域自身，保持上方 AI 对话输入框及外层视口不动
        const pane = section.closest('.cap-settings')
        if (pane && section.getBoundingClientRect().bottom > pane.getBoundingClientRect().bottom) {
          pane.scrollTop +=
            section.getBoundingClientRect().top - pane.getBoundingClientRect().top - 10
        }
      }}
    >
      <summary className="cap-row" data-testid={testId}>
        {label}
        <span className="cap-detail-value" title={hint || value}>
          <span>{value}</span>
          <ChevronRight size={15} />
        </span>
      </summary>
      <div className="cap-fields cap-subfields">{children}</div>
    </details>
  )
}
