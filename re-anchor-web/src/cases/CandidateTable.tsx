import type { TestResult } from '../contracts'
import { label } from '../presentation'

const names: Record<string, string> = {
  tag: '标签',
  role: '角色',
  name: '名称',
  text: '文本',
  attribute: '属性',
  ancestor: '祖先',
  self: '自身',
  adjacent: '相邻',
  descendant: '后代',
  layoutDescendant: '有布局框的后代',
  visible: '可见',
}

export function CandidateTable({ details }: { details: NonNullable<TestResult['details']> }) {
  const { candidates = [], signals = [], conflicts = [], missingUnits = [], note } = details
  return (
    <>
      {note && <p className="note">{note}</p>}
      {conflicts.length > 0 && (
        <p className="note caution">
          存在 {conflicts.length} 处冲突 ·{' '}
          {[...new Set(conflicts.map((item) => label(item.reasonCode)))].join('、')}
        </p>
      )}
      {missingUnits.length > 0 && (
        <p className="note caution">未覆盖区域 · {missingUnits.join('、')}</p>
      )}
      {candidates.length > 0 && (
        <div className="case-detail">
          <h3>候选评分 · {candidates.length}</h3>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>对象</th>
                  <th>来源</th>
                  <th>匹配分</th>
                  <th>特征贡献</th>
                  <th>结果</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((c, i) => (
                  <tr key={i}>
                    <td>
                      {c.label || c.key}
                      <small className="block-key">{c.key}</small>
                    </td>
                    <td>{c.direct ? '直接' : '相似'}</td>
                    <td>{Math.round(c.score * 100)}%</td>
                    <td>
                      {c.featureScores
                        .map((hit, j) => {
                          const signal = signals[j]
                          if (!signal) return '特征 ' + (j + 1) + (hit ? ' ✓' : ' ×')
                          return (
                            (names[signal.kind] || signal.kind) +
                            ' ' +
                            (hit ? signal.weight : 0) +
                            '/' +
                            signal.weight
                          )
                        })
                        .join(' · ') || '—'}
                    </td>
                    <td className={c.winner ? 'good' : 'muted'}>{c.winner ? '命中' : '排除'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <details>
        <summary>完整调试信息</summary>
        <pre>{JSON.stringify(details, null, 2)}</pre>
      </details>
    </>
  )
}
