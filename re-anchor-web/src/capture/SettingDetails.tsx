import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

type Props = {
  label: string
  value: string
  hint?: string
  testId: string
  children: ReactNode
}

export function SettingDetails({ label, value, hint, testId, children }: Props) {
  return (
    <details
      className="cap-details"
      onToggle={(event) => {
        const section = event.currentTarget
        if (!section.open) return
        // Only move the settings pane. Keep the AI input and the page in place.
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
