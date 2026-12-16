import { useEffect, useState } from 'react'
import { MousePointer2 } from 'lucide-react'
import { invoke } from '../bridge'
import type { TargetChoice } from '../contracts'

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
  useEffect(() => {
    if (!active) return
    let current = true
    fail(false)
    void invoke('capture.hint', { id: active, enabled: true }).catch(() => {
      if (current) fail(true)
    })
    return () => {
      current = false
      void invoke('capture.hint', { id: active, enabled: false }).catch(() => {})
    }
  }, [active])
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
