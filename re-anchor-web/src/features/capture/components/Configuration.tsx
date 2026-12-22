/**
 * 本文件职责：聚合当前草稿目标的全部编辑表单项（重选/移除操作栏、名称、DOM 层级选择、屏蔽方式与试看按钮、生效网址归属及匹配范围选项）。
 * 在界面/业务链路中的位置：位于 src/features/capture/components/，渲染于采集面板下方设置区域（Split.settings）。
 */

import type { ReactNode } from 'react'
import { Button, Input, Segmented, Select } from 'antd'
import { MousePointerClick, X } from 'lucide-react'
import type { Mask } from '../../../lib/contracts'
import { masks } from '../../../shared/utils/rules'
import { changeEntry, removeEntries, type Board } from '../model/board'
import { DestinationForm } from './Destination'
import { Options } from './Options'

/** 屏蔽方式分段控件选项的悬停说明。 */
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
  blockPage?: () => void
  apply: (next: Board, editing?: string) => void
  collectionSize: number
  fixedDestination: boolean
  layer: (id: string) => void
}

/**
 * 单个屏蔽目标的完整配置表单组件。
 * 对文本类字段（名称、CSS、意图等）传入合并键给 apply，避免连续打字产生碎片化的撤销步骤。
 *
 * @param props.board 当前采集画板状态
 * @param props.url 当前网页网址
 * @param props.preview 外层注入的「预览屏蔽」切换按钮节点
 * @param props.pick 在网页重新点选替换当前目标的回调
 * @param props.apply 提交新画板至历史栈的回调
 * @param props.collectionSize 采集清单中现有条目数量
 * @param props.fixedDestination 清单中是否存在已绑定策略/规则的目标
 * @param props.layer 切换点选元素父子层级（capture.layer）的回调
 */
export function Configuration({
  board,
  url,
  apply,
  pick,
  blockPage,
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
          {blockPage && (
            <Button size="small" data-testid="block-current" onClick={blockPage}>
              屏蔽整页
            </Button>
          )}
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
            key.length === 1 &&
            ['css', 'textFilter', 'intent', 'position', 'condition'].includes(key[0])
          apply(
            changeEntry(board, { fields: { ...fields, ...patch } }),
            text ? key[0] + active : undefined,
          )
        }}
      />
    </div>
  )
}
