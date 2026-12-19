/**
 * 本文件职责：渲染单个采集目标的匹配范围选择（特定/位置/同类/按条件、浮层、网格卡位、前 N 项）、多候选切换、复合条件构建器及高级 CSS/意图配置。
 * 在界面/业务链路中的位置：位于 src/features/capture/components/，作为 Configuration 表单下半部分的定位参数编辑器。
 */

import { Input, InputNumber, Select } from 'antd'
import { Plus, Trash2 } from 'lucide-react'
import type { Condition, Mode, PickedTarget, TextFilterOp } from '../../../lib/contracts'
import { modes, modeOf, matchLabel } from '../../../shared/utils/rules'
import { SettingDetails } from './SettingDetails'
import { candidatesOf, requiresCandidateChoice, type Draft } from '../model/plan'

type Props = { draft: Draft; update: (next: Partial<Draft>) => void; pick: PickedTarget }

/** 条件匹配模式下支持的操作符中文映射表。 */
const comparisons = {
  contains: '包含',
  equals: '等于',
  lt: '小于',
  gt: '大于',
  lte: '不超过',
  gte: '不低于',
}

/**
 * 复合条件（最多 4 组 AND 条件）编辑器，用于「按条件」匹配模式配置行内字段 CSS、属性名、比较符与比较值。
 */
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

/**
 * 目标定位选项组件。
 * 根据候选指纹特征（悬浮面板、网格固定卡位、按序前 N 项或常规元素）展示对应范围说明或模式切换器，并折叠收纳高级意图与 CSS 编辑。
 *
 * @param props.draft 当前目标草稿字段
 * @param props.update 草稿增量更新回调
 * @param props.pick 原始点选目标及其多候选方案
 */
export function Options({ draft, update, pick }: Props) {
  const choices = candidatesOf(pick)
  const fp = choices[draft.index].fingerprint

  // CSS-First v2 规则：CSS 选择器仅作只读展示（由点选或上方 AI 自动生成/改写），不开放手工编辑
  if (fp.schemaVersion === 2 && fp.enginePolicy === 'css-v1') {
    const filterOp = draft.textFilter?.op ?? 'none'
    const filterValue = draft.textFilter?.value ?? ''
    return (
      <>
        <div className="field">
          <span>CSS 选择器</span>
          <code
            aria-label="CSS 选择器（只读）"
            data-testid="css-selector"
            className="cap-readonly-code"
          >
            {draft.css || '—'}
          </code>
          <small>由点选或上方 AI 自动生成，如需调整范围请在上方直接告诉 AI。</small>
        </div>
        <div className="cap-row">
          内容过滤
          <div className="actions flex">
            <Select
              aria-label="内容过滤方式"
              style={{ width: 108 }}
              value={filterOp}
              options={[
                { value: 'none', label: '不限制' },
                { value: 'contains', label: '包含文字' },
                { value: 'equals', label: '等于文字' },
                { value: 'notContains', label: '排除文字' },
              ]}
              onChange={(op) =>
                update({
                  textFilter: op === 'none' ? null : { op: op as TextFilterOp, value: filterValue },
                })
              }
            />
            {filterOp !== 'none' && (
              <Input
                className="flex"
                aria-label="过滤文本内容"
                placeholder="输入页面中实际出现的文字，如 广告"
                maxLength={256}
                value={filterValue}
                onChange={(e) =>
                  update({
                    textFilter: { op: filterOp as TextFilterOp, value: e.target.value },
                  })
                }
              />
            )}
          </div>
        </div>
      </>
    )
  }

  const waitingForChoice = requiresCandidateChoice(draft)
  const sameSelector = draft.css.trim() === fp.target?.css?.[0]
  const grid = sameSelector ? fp.target?.layoutGroup : undefined
  const popup = sameSelector && fp.target?.popup
  const take = sameSelector && draft.mode === 'many' && fp.target?.take

  /** 切换候选方案，同时清除待确认标志（unconfirmedCss）并同步新候选的默认 CSS、模式、条件与位置。 */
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
            {pick.candidates.length ? '待上方确认' : '等待上方 AI 确认定位'}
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
              // 切换单元素/批量模式时，若候选列表中存在对应基数的专用候选则自动切换过去，以保持最优定位信号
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
                // 若用户把自定义 CSS 改回与原始特殊指纹（网格/浮层/前 N 项）完全一致，同步恢复原匹配模式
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
