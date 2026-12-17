import { Input, InputNumber, Select } from 'antd'
import { Plus, Trash2 } from 'lucide-react'
import type { Condition, Mode, PickedTarget } from '../contracts'
import { modes, modeOf, matchLabel } from '../shared/rules'
import { SettingDetails } from './SettingDetails'
import { candidatesOf, requiresCandidateChoice, type Draft } from './plan'

type Props = { draft: Draft; update: (next: Partial<Draft>) => void; pick: PickedTarget }

const comparisons = {
  contains: '包含',
  equals: '等于',
  lt: '小于',
  gt: '大于',
  lte: '不超过',
  gte: '不低于',
}

function Conditions({ value, set }: { value: Condition; set: (value: Condition) => void }) {
  const { and, ...first } = value
  const fields = [first, ...(and ?? [])]
  function change([head, ...tail]: typeof fields) {
    set(tail.length ? { ...head, and: tail } : head)
  }
  return (
    <div className="cap-fields">
      <small>同时满足以下条件。字段留在同行查找，:scope 表示整行。</small>
      {fields.map((c, i) => {
        const apply = (patch: Partial<Condition>) =>
          change(fields.map((item, j) => (i === j ? { ...item, ...patch } : item)))
        return (
          <div className="cap-condition" key={i}>
            <div className="actions">
              <Input
                className="flex"
                aria-label="行内字段 CSS"
                placeholder="字段 CSS，如 .stock"
                value={c.css}
                onChange={(e) => apply({ css: e.target.value })}
              />
              <Input
                className="flex"
                aria-label="比较属性"
                placeholder="属性（默认文本）"
                value={c.attribute || ''}
                onChange={(e) => apply({ attribute: e.target.value || undefined })}
              />
            </div>
            <div className="actions">
              <Select
                aria-label="比较方式"
                value={c.op}
                onChange={(op) => apply({ op })}
                style={{ width: 99 }}
                options={Object.entries(comparisons).map(([value, label]) => ({ value, label }))}
              />
              <Input
                className="flex"
                aria-label="比较值"
                placeholder="比较值"
                value={c.value}
                onChange={(e) => apply({ value: e.target.value })}
              />
              {fields.length > 1 && (
                <button
                  className="cap-icon"
                  aria-label={'移除条件 ' + (i + 1)}
                  onClick={() => change(fields.filter((_, j) => j !== i))}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          </div>
        )
      })}
      {fields.length < 4 && (
        <button
          className="link"
          onClick={() => change([...fields, { css: '', op: 'equals', value: '' }])}
        >
          <Plus size={14} />
          添加条件
        </button>
      )}
    </div>
  )
}

export function Options({ draft, update, pick }: Props) {
  const choices = candidatesOf(pick)
  const fp = choices[draft.index].fingerprint
  const waitingForChoice = requiresCandidateChoice(draft)
  const sameSelector = draft.css.trim() === fp.target.css[0]
  const grid = sameSelector ? fp.target.layoutGroup : undefined
  const popup = sameSelector && fp.target.popup
  const take = sameSelector && draft.mode === 'many' && fp.target.take
  function selectCandidate(index: number, mode?: Mode) {
    const fp = choices[index].fingerprint
    update({
      index,
      css: fp.target.css[0],
      unconfirmedCss: undefined,
      mode: mode || modeOf(fp),
      condition: fp.condition ?? draft.condition,
      position: fp.position ?? draft.position,
    })
  }
  return (
    <>
      <label className="cap-row">
        匹配范围
        {waitingForChoice ? (
          <span className="muted">
            {pick.candidates.length ? '待选择' : '请重选或填写定位 CSS'}
          </span>
        ) : popup ? (
          <span data-testid="popup-scope">{matchLabel(fp)}</span>
        ) : grid ? (
          <div className="cap-match-scope">
            <span>{matchLabel(fp)}</span>
            {((grid.row && grid.column) || !!grid.cells?.length) && (
              <small className="muted" data-testid="fixed-card-slot">
                固定卡位 · 换一换后仍屏蔽{grid.cells?.length > 1 ? '这些位置' : '这里'}
              </small>
            )}
          </div>
        ) : take ? (
          <span data-testid="ordered-scope">{matchLabel(fp)}</span>
        ) : (
          <Select
            aria-label="匹配范围"
            value={draft.mode}
            options={Object.entries(modes).map(([value, label]) => ({ value, label }))}
            onChange={(mode) => {
              const next = choices.findIndex(
                (c) => modeOf(c.fingerprint) === (mode === 'specific' ? 'specific' : 'many'),
              )
              if (
                next >= 0 &&
                modeOf(choices[draft.index].fingerprint) !== modeOf(choices[next].fingerprint)
              )
                selectCandidate(next, mode)
              else update({ mode })
            }}
          />
        )}
      </label>
      {draft.mode === 'position' && (
        <label className="cap-row">
          第几项
          <InputNumber
            aria-label="第几项"
            min={1}
            precision={0}
            value={draft.position}
            onChange={(v) => update({ position: v ?? 1 })}
          />
        </label>
      )}
      {draft.mode === 'condition' && (
        <Conditions value={draft.condition} set={(condition) => update({ condition })} />
      )}
      {(choices.length > 1 || (waitingForChoice && pick.candidates.length > 0)) && (
        <label className="cap-row">
          候选方案
          <Select
            aria-label="候选方案"
            value={waitingForChoice ? undefined : draft.index}
            placeholder="请选择范围"
            onChange={(i) => selectCandidate(i)}
            options={choices.map((choice, i) => ({
              value: i,
              label: choice.name + (choice.count ? ' · ' + choice.count + ' 项' : ''),
            }))}
          />
        </label>
      )}
      <SettingDetails label="高级配置" value="屏蔽意图与目标 CSS" testId="advanced">
        <label className="field">
          屏蔽意图
          <Input.TextArea
            value={draft.intent}
            aria-label="屏蔽意图"
            maxLength={4096}
            autoSize={{ minRows: 1, maxRows: 4 }}
            onChange={(e) => update({ intent: e.target.value })}
          />
        </label>
        <label className="field">
          目标 CSS
          <Input.TextArea
            aria-label="局部 CSS"
            className="code"
            autoSize={{ minRows: 1, maxRows: 5 }}
            value={draft.css}
            onChange={(e) =>
              update({
                css: e.target.value,
                ...(e.target.value.trim() === fp.target.css[0] &&
                  (fp.target.layoutGroup || fp.target.popup || fp.target.take) && {
                    mode: modeOf(fp),
                  }),
              })
            }
          />
          <small>
            {draft.css !== choices[draft.index].fingerprint.target.css[0]
              ? '自定义 CSS 会替换目标的定位条件。'
              : choices[draft.index].explanation}
          </small>
        </label>
      </SettingDetails>
    </>
  )
}
