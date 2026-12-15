import { Sparkles } from 'lucide-react'
import type { Analysis } from '../contracts'
export function AnalysisCard({ advice }: { advice: Analysis }) {
  return (
    <div className="analysis-card">
      <div className="line">
        <h3>
          <Sparkles size={15} />
          自愈分析报告
        </h3>
        <strong>
          {advice.source === 'fixture' ? '样例 · ' : ''}可信度 {advice.confidence}/100
        </strong>
      </div>
      <p>{advice.reason}</p>
      {advice.question && <p>{advice.question}</p>}
      {advice.risks?.length > 0 && (
        <div className="warn">
          需要注意
          <ul>
            {advice.risks.map((risk, i) => (
              <li key={i}>{risk}</li>
            ))}
          </ul>
        </div>
      )}
      <small>分数仅供参考，实际范围以高亮预览为准。</small>
    </div>
  )
}
