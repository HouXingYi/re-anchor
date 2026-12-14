import { Button, Input, Checkbox } from 'antd'
import { Copy } from 'lucide-react'

import { scopeLabels, label } from '../presentation'
import { useAction } from '../shared/hooks'
import { Heading } from '../shared/components'
import { clipboard } from '../bridge'

import { canPublish } from './evidence'
import type { IntentEditorState } from './useIntent'
import type { PreviewState } from './usePreview'

type Props = {
  state: IntentEditorState
  results: PreviewState
  requestPublish: () => void
  discard: () => void
}

export function CandidateEditor({ state, results, requestPublish, discard }: Props) {
  const { perform } = useAction()
  const {
    draft,
    fingerprint: fp,
    selectCandidate,
    updateCss,
    feedback,
    setFeedback,
    thinking,
    compile,
    suggestion,
    stopAgent,
  } = state
  const { counts, raw, setRaw, problem, report, preview } = results
  if (!draft || !fp) return null
  return (
    <section className="unit">
      <Heading extra={<span className="badge">{scopeLabels[fp.target.cardinality]}</span>}>
        候选方案
      </Heading>
      {draft.options.map((c, i) => (
        <button
          className="candidate"
          key={i}
          aria-pressed={draft.selected === i}
          onClick={() => {
            setRaw(false)
            selectCandidate(i)
          }}
        >
          <div className="line">
            <strong>{c.name}</strong>
            <small>{counts[i] === undefined ? '点击预览' : '原方案 ' + counts[i] + ' 项'}</small>
          </div>
          <small>{c.explanation || '沿用当前区域、目标特征和排除条件。'}</small>
        </button>
      ))}
      <div className="line">
        <strong>局部 CSS</strong>
        <button
          className="link"
          disabled={!draft.css.trim()}
          onClick={() => perform(() => clipboard(draft.css), '已复制 CSS')}
        >
          <Copy size={13} />
          复制
        </button>
      </div>
      <Input.TextArea
        className="code"
        aria-label="CSS 选择器"
        autoSize={{ minRows: 2, maxRows: 7 }}
        value={draft.css}
        onChange={(e) => {
          updateCss(e.target.value)
        }}
      />
      <p className="muted wrap">
        范围 · {fp.region?.css || '当前文档'}
        {fp.units && ' / ' + fp.units.css}。CSS 不含完整身份、排除或跨层条件。
      </p>
      <Checkbox
        checked={raw}
        onChange={(e) => {
          setRaw(e.target.checked)
        }}
      >
        只看原始 CSS 命中（不用于发布）
      </Checkbox>
      <div className="actions">
        <Input
          className="flex"
          aria-label="候选反馈"
          value={feedback}
          maxLength={360}
          onChange={(e) => setFeedback(e.target.value)}
          placeholder="补充误选或漏选情况，不填敏感信息"
        />
        <Button disabled={!feedback.trim()} loading={thinking} onClick={() => compile(report)}>
          重新分析
        </Button>
      </div>
      {thinking && (
        <button className="link" onClick={stopAgent}>
          停止分析
        </button>
      )}
      {problem && (
        <div role="alert" className="note error">
          {problem}
        </div>
      )}
      {report && (
        <div aria-live="polite" className={'note ' + (canPublish(report) ? 'positive' : 'caution')}>
          <div>
            <strong>
              {raw ? '原始 CSS' : label(report.decision)} · 命中 {report.count} 项
            </strong>
            <p>
              原始 CSS {report.rawCount ?? report.verification?.rawCount ?? report.count} 项 ·{' '}
              {label(report.source)}
            </p>
            {!!report.missingUnits?.length && <p>漏选 {report.missingUnits.join('、')}</p>}
            {report.reasonCode && <p>{label(report.reasonCode)}</p>}
            <p>{(report.items || report.labels)?.slice(0, 10).join('、')}</p>
            {!raw && suggestion?.question && <p>{suggestion.question}</p>}
          </div>
        </div>
      )}
      <div className="actions">
        <Button disabled={!draft.css.trim()} onClick={preview}>
          重新预览
        </Button>
        <Button
          type="primary"
          className="flex"
          disabled={raw || thinking || !canPublish(report)}
          onClick={requestPublish}
        >
          确认保存指纹
        </Button>
      </div>
      <button className="link" onClick={discard}>
        放弃本次草稿
      </button>
    </section>
  )
}
