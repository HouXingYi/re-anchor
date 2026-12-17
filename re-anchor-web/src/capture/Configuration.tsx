import type { ReactNode } from 'react'
import { Button, Input, Segmented, Select } from 'antd'
import { MousePointerClick, X } from 'lucide-react'
import type { Mask } from '../contracts'
import { masks } from '../shared/rules'
import { changeEntry, removeEntries, type Board } from './board'
import { DestinationForm } from './Destination'
import { Options } from './Options'

const maskHints: Record<Mask, string> = {
  transparent: '保留原貌，禁止操作',
  overlay: '用遮罩盖住内容，禁止操作',
  blur: '模糊显示内容，禁止操作',
}

type Props = {
  board: Board
  url: string
  preview: ReactNode
  pick: () => void
  apply: (next: Board, editing?: string) => void
  collectionSize: number
  fixedDestination: boolean
  layer: (id: string) => void
}

export function Configuration({
  board,
  url,
  apply,
  pick,
  collectionSize,
  fixedDestination,
  layer,
  preview,
}: Props) {
  const { targets, active, route } = board
  const entry = targets[active]
  const { fields } = entry
  const { layers, layerId } = entry.pick
  return (
    <div className="cap-fields">
      <div className="line cap-target-tools">
        <h3>{entry.id ? '编辑目标' : '屏蔽目标'}</h3>
        <div className="actions">
          <Button
            size="small"
            icon={<MousePointerClick size={13} />}
            title="在网页上重新点选，替换当前目标"
            data-testid="repick"
            onClick={pick}
          >
            重选
          </Button>
          {!entry.id && (
            <button
              className="cap-remove"
              title="从草稿移除当前目标，可撤销"
              aria-label="移除当前草稿目标"
              onClick={() => apply(removeEntries(board, [active]))}
            >
              <X size={13} />
              移除
            </button>
          )}
        </div>
      </div>
      <label className="cap-row">
        目标名称
        <Input
          data-testid="draft-name"
          aria-label="目标名称"
          maxLength={160}
          value={entry.name}
          onChange={(e) => apply(changeEntry(board, { name: e.target.value }), 'name' + active)}
        />
      </label>
      {layers && layers.length > 1 && (
        <label className="cap-row">
          选择层级
          <Select
            aria-label="选择层级"
            value={layerId}
            data-testid="layers"
            onChange={layer}
            options={layers.map((l) => ({ value: l.id, label: l.name }))}
          />
        </label>
      )}
      <div className="cap-row">
        屏蔽方式
        <div className="cap-mask-tools">
          <Segmented
            block
            aria-label="屏蔽方式"
            className="cap-masks flex"
            value={entry.mask}
            options={Object.entries(masks).map(([value, label]) => ({
              value,
              label: label.slice(0, 2),
              title: maskHints[value as Mask],
            }))}
            onChange={(mask) => apply(changeEntry(board, { mask: mask as Mask }))}
          />
          {preview}
        </div>
      </div>
      <DestinationForm
        url={url}
        board={board}
        collectionSize={collectionSize}
        fixedDestination={fixedDestination}
        update={(change, key) => apply({ ...board, route: { ...route, ...change } }, key)}
      />
      <Options
        draft={fields}
        pick={entry.pick}
        update={(patch) => {
          const key = Object.keys(patch)
          const text =
            key.length === 1 && ['css', 'intent', 'position', 'condition'].includes(key[0])
          apply(
            changeEntry(board, { fields: { ...fields, ...patch } }),
            text ? key[0] + active : undefined,
          )
        }}
      />
    </div>
  )
}
