/**
 * 本文件职责：渲染同一页面内多轮采集暂存的「采集清单」视图，支持全选/单选勾选、查看核验状态与失败明细、返回编辑、移出条目及批量保存所选目标。
 * 在界面/业务链路中的位置：位于 src/features/capture/components/，当用户在 Capture 面板点击「采集清单」时整屏切换展示。
 */

import { useId } from 'react'
import { Button, Checkbox } from 'antd'
import { ArrowLeft, CircleAlert, CircleCheck, ListChecks } from 'lucide-react'
import { masks, matchLabel } from '../../../shared/utils/rules'
import { toTarget, type Entry } from '../model/board'

/** 采集清单中暂存的单条待保存目标项，记录加入时的命中数量与最近一次提交失败诊断信息。 */
export type CaptureCollectionItem = {
  id: string
  entry: Entry
  count: number
  problem?: string
}

type Props = {
  items: readonly CaptureCollectionItem[]
  selected: ReadonlySet<string>
  disabled: boolean
  pending: boolean
  message?: string
  error?: string
  sharedImpact?: number
  onBack: () => void
  onToggle: (id: string) => void
  onToggleAll: () => void
  onEdit: (id: string) => void
  onRemove: (id: string) => void
  onSave: () => void
}

/**
 * 采集清单管理视图组件。
 * 允许用户分批勾选需要落库的目标，未勾选项将继续留在清单中；提交前若有某条复核失败，会直接在对应卡片下方显示待复核原因。
 */
export function CaptureCollection({
  items,
  selected,
  disabled,
  pending,
  message,
  error,
  sharedImpact = 0,
  onBack,
  onToggle,
  onToggleAll,
  onEdit,
  onRemove,
  onSave,
}: Props) {
  const heading = useId()
  const selectedCount = items.filter((item) => selected.has(item.id)).length
  const allSelected = items.length > 0 && selectedCount === items.length
  const mixed = selectedCount > 0 && !allSelected
  const locked = disabled || pending
  return (
    <section
      className="cap-workbench cap-collection"
      aria-labelledby={heading}
      aria-busy={pending}
      data-testid="capture-collection"
    >
      <header className="panel-title">
        <h2 id={heading}>
          <ListChecks size={17} aria-hidden="true" />
          采集清单
        </h2>
        <Button
          size="small"
          type="text"
          icon={<ArrowLeft size={14} aria-hidden="true" />}
          disabled={locked}
          data-testid="collection-back"
          onClick={onBack}
        >
          返回采集
        </Button>
      </header>
      <div className="cap-collection-body">
        {error && (
          <p className="note error" role="alert" data-testid="collection-error">
            <CircleAlert size={14} aria-hidden="true" />
            {error}
          </p>
        )}
        {message && (
          <p className="note positive" role="status" data-testid="collection-message">
            <CircleCheck size={14} aria-hidden="true" />
            {message}
          </p>
        )}
        {items.length ? (
          <>
            <p className="muted">勾选本次要保存的目标。其余目标继续留在清单里。</p>
            <div className="line cap-collection-select-all">
              <Checkbox
                checked={allSelected}
                indeterminate={mixed}
                disabled={locked}
                data-testid="collection-all"
                onChange={onToggleAll}
              >
                全选
              </Checkbox>
              <small>{items.length} 项待保存</small>
            </div>
            <ul className="cap-collection-items" aria-label="待保存目标">
              {items.map(({ id, entry, count, problem }) => {
                const name = entry.name.trim() || '未命名目标'
                const checked = selected.has(id)
                const needsReview = !!problem || !count
                const fingerprint = toTarget(entry).fingerprint
                return (
                  <li
                    key={id}
                    className="cap-collection-item"
                    data-testid="collection-item"
                    data-item-id={id}
                    data-checked={checked}
                  >
                    <Checkbox
                      aria-label={'选择 ' + name}
                      checked={checked}
                      disabled={locked}
                      data-testid="collection-select"
                      onChange={() => onToggle(id)}
                    />
                    <div className="cap-collection-details">
                      <strong>{name}</strong>
                      <small>
                        {matchLabel(fingerprint)} · {masks[entry.mask]}
                      </small>
                      <div className="line cap-collection-item-footer">
                        <small className={needsReview ? 'warn' : 'good'}>
                          {needsReview
                            ? '待复核'
                            : (fingerprint.target?.popup ? '展开时已核验' : '已核验') +
                              ' · ' +
                              count +
                              ' 处'}
                        </small>
                        <div className="actions">
                          <Button
                            aria-label={'编辑 ' + name}
                            disabled={locked}
                            size="small"
                            type="text"
                            data-testid="collection-edit"
                            onClick={() => onEdit(id)}
                          >
                            编辑
                          </Button>
                          <Button
                            aria-label={'移出清单 ' + name}
                            disabled={locked}
                            size="small"
                            type="text"
                            data-testid="collection-remove"
                            onClick={() => onRemove(id)}
                          >
                            移出
                          </Button>
                        </div>
                      </div>
                      {problem && <p className="cap-collection-problem warn">{problem}</p>}
                    </div>
                  </li>
                )
              })}
            </ul>
          </>
        ) : (
          <div className="empty mini">
            <ListChecks size={22} aria-hidden="true" />
            <h3>采集清单为空</h3>
            <p>在采集面板确认目标后，它会出现在这里。</p>
          </div>
        )}
      </div>
      <footer className="cap-footer">
        {sharedImpact > 0 && (
          <p className="note caution">
            按当前共享规则设置，本次保存也会更新 {sharedImpact} 个已保存目标的生效网址。
          </p>
        )}
        <div className="line cap-collection-save">
          <strong role="status">已选 {selectedCount} 项</strong>
          <Button
            type="primary"
            disabled={locked || selectedCount === 0}
            loading={pending}
            data-testid="collection-save"
            onClick={onSave}
          >
            {selectedCount ? '保存所选（' + selectedCount + '）' : '保存所选'}
          </Button>
        </div>
      </footer>
    </section>
  )
}
