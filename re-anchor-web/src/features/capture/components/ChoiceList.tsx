/**
 * 本文件职责：渲染 AI 追问澄清阶段的候选目标按钮列表，支持鼠标悬停或键盘聚焦时在左侧网页上实时高亮对应候选项。
 * 在界面/业务链路中的位置：位于 src/features/capture/components/，嵌入在 Analyze.tsx 的 AI 回复气泡中。
 */

import { useEffect, useState } from 'react'
import { MousePointer2 } from 'lucide-react'
import type { TargetChoice } from '../../../lib/contracts'
import { useStudio } from '../../../shared/hooks/useStudio'
import { tabInvoke } from '../services/scope'

/**
 * AI 澄清候选项交互列表组件。
 *
 * @param props.items AI 给出的候选目标数组
 * @param props.choose 点击选中某一项时的回调
 * @param props.direct true 表示点击直接按节点加入草稿，false 表示将选择作为下一轮对话发给 AI
 */
export function ChoiceList({
  items,
  choose,
  direct,
}: {
  direct?: boolean
  items: TargetChoice[]
  choose: (item: TargetChoice) => void
}) {
  const [active, show] = useState<string>()
  const [failed, fail] = useState(false)
  const { tabId, tabActive, tabActivation } = useStudio()

  // 悬停或聚焦某个候选项时向扩展发送 capture.hint 高亮提示；移出或卸载时成对关闭提示，防止残留高亮框
  useEffect(() => {
    if (!active || tabActive === false) return
    let current = true
    fail(false)
    void tabInvoke(tabId, 'capture.hint', { id: active, enabled: true }, tabActivation).catch(
      () => {
        if (current) fail(true)
      },
    )
    return () => {
      current = false
      void tabInvoke(tabId, 'capture.hint', { id: active, enabled: false }, tabActivation).catch(
        () => {},
      )
    }
  }, [active, tabId, tabActive, tabActivation])
  return (
    <div className="cap-choices" role="group" aria-label="选择屏蔽目标">
      {items.map((item, i) => (
        <button
          type="button"
          key={item.id}
          data-testid={'choice-' + i}
          onMouseEnter={() => show(item.id)}
          onMouseLeave={() => show(undefined)}
          onFocus={() => show(item.id)}
          onBlur={() => show(undefined)}
          onClick={() => choose(item)}
        >
          <span>{i + 1}</span>
          {item.label}
          <MousePointer2 size={14} />
        </button>
      ))}
      <small>
        {active && failed
          ? '页面有变化，请重新描述或点选。'
          : direct
            ? '悬停预览，点击加入草稿。也可以直接回复。'
            : '悬停预览，点击告诉 AI 你的选择。也可以直接回复。'}
      </small>
    </div>
  )
}
