import { Button, Input } from 'antd'
import { ChevronRight, Focus, Layers, Sparkles } from 'lucide-react'

import { useStudio } from '../shared/hooks'
import { Heading, Mode } from '../shared/components'

import type { IntentEditorState } from './useIntent'

export function IntentEditor({ state }: { state: IntentEditorState }) {
  const { mode } = useStudio()
  const {
    suggestion,
    scope,
    scopes,
    draft,
    intent,
    feedback,
    setFeedback,
    thinking,
    notice,
    selectScope,
    adjust,
    clarify,
    compile,
    stopAgent,
  } = state
  return (
    <section className="unit">
      <Heading extra={<Mode value={suggestion?.mode || mode} />}>
        <Sparkles size={15} className="accent" />
        匹配意图
      </Heading>
      {!draft ? (
        <>
          {suggestion?.question && <div className="note">{suggestion.question}</div>}
          {scopes.length > 1 && <p className="muted">将来新增的同类项也需要匹配吗？</p>}
          <div className="actions equal">
            {scopes.map((s) => (
              <Button
                key={s}
                type={scope === s ? 'primary' : 'default'}
                icon={s === 'one' ? <Focus size={15} /> : <Layers size={15} />}
                onClick={() => selectScope(s)}
              >
                {s === 'one' ? '仅此对象' : '整组，含新增'}
              </Button>
            ))}
          </div>
          {suggestion?.suggestions?.map((text, i) => (
            <button
              key={i}
              className="suggestion"
              onClick={() => adjust(text, scopes.length > 1 ? undefined : scopes[0])}
            >
              {text}
              <ChevronRight size={14} />
            </button>
          ))}
          <Input.TextArea
            autoSize={{ minRows: 2, maxRows: 6 }}
            placeholder="描述要匹配的目标和排除范围"
            aria-label="匹配意图"
            value={intent}
            maxLength={1000}
            onChange={(e) => adjust(e.target.value, scope)}
          />
          {suggestion?.job && (
            <Input
              aria-label="补充意图"
              placeholder="补充说明，回答上方问题"
              value={feedback}
              maxLength={360}
              onChange={(e) => setFeedback(e.target.value)}
            />
          )}
          <div className="actions">
            <Button loading={thinking} onClick={() => clarify()}>
              <Sparkles size={15} />
              继续澄清
            </Button>
            <Button
              type="primary"
              className="flex"
              disabled={!intent.trim() || !scope || thinking}
              onClick={() => compile()}
            >
              确认意图
            </Button>
          </div>
          {thinking && (
            <button className="link" onClick={stopAgent}>
              停止分析，继续手动编辑
            </button>
          )}
        </>
      ) : (
        <div className="block-intent">
          {intent}
          <button className="link" onClick={() => adjust(intent, scope)}>
            修改
          </button>
        </div>
      )}
      {notice && <p className="muted warn">{notice}</p>}
    </section>
  )
}
