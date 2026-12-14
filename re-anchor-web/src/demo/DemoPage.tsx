import { useState } from 'react'
import {
  Box,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Layers,
  PackageCheck,
  Truck,
} from 'lucide-react'

import { useStudio, useWire } from '../shared/hooks'

import { demoAction } from './bridge'
import { products } from './fixtures'

import './demo.css'

export default function DemoPage() {
  const { workspace } = useStudio()
  const [expanded, setExpanded] = useState(true)
  const [action, setAction] = useState('')
  const [blocked, setBlocked] = useState(false)
  const [picking, pick] = useState(false)
  const [targets, highlight] = useState<string[]>([])
  useWire<string[]>('demo.highlight', highlight)
  useWire<boolean>('demo.pick', pick)
  useWire<boolean>('demo.block', setBlocked)
  useWire<boolean>('demo.expand', setExpanded)
  return (
    <div className={'demo' + (picking ? ' picking' : '')}>
      <header>
        <PackageCheck size={24} />
        <strong>北岸履约中心</strong>
        <span>订单管理</span>
        <small>本地示例 · 刷新重置</small>
      </header>
      <main>
        <p className="muted">履约管理　 /　 订单详情</p>
        <div className="line">
          <h1>订单 SO-2026-0518</h1>
          <span className="state">
            <Clock />
            待发货
          </span>
        </div>
        <div className="demo-grid">
          <section>
            <ClipboardList />
            <div>
              <small>销售渠道</small>
              <strong>华东自营店</strong>
            </div>
          </section>
          <section>
            <Box />
            <div>
              <small>商品数量</small>
              <strong>3 种 / 4 件</strong>
            </div>
          </section>
          <section>
            <Truck />
            <div>
              <small>配送方式</small>
              <strong>标准快递</strong>
            </div>
          </section>
        </div>
        <section>
          <div className="line">
            <h3>收货信息</h3>
            <button
              disabled={workspace !== 'browse'}
              onClick={() => setAction('这是地址编辑，不属于商品操作。')}
            >
              编辑
            </button>
          </div>
          <p className="muted">林女士　 ·　 138 **** 0128　 ·　 上海市浦东新区　示例路 ** 号</p>
        </section>
        <section className="demo-goods" data-package="package-1">
          <div className="line">
            <h3>
              <Layers size={16} />
              包裹 01
            </h3>
            <button
              disabled={workspace !== 'browse' || picking}
              onClick={() => {
                demoAction(expanded ? '收起包裹 01' : '展开包裹 01')
                setExpanded(!expanded)
              }}
            >
              {expanded ? '收起' : '展开'}
              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          </div>
          {expanded && (
            <>
              <div className="demo-row muted">
                <span>商品名称 / SKU</span>
                <span>数量</span>
                <span>单价</span>
                <span>操作</span>
              </div>
              {products.map(([key, name, qty, price], i) => (
                <div className="demo-row" data-item={key} key={key}>
                  <div className="demo-product">
                    <span className={'tile t' + i}>
                      <Box size={21} />
                    </span>
                    <div>
                      {name}
                      <small>{key}</small>
                    </div>
                  </div>
                  <span>× {qty}</span>
                  <span>¥ {price}</span>
                  <button
                    className={'item-edit' + (targets.includes(key) ? ' found' : '')}
                    data-op="edit-item"
                    disabled={workspace !== 'browse' || (blocked && targets.includes(key))}
                    onClick={() => {
                      if (!demoAction('编辑商品', key))
                        setAction('已打开 ' + name + ' 的编辑面板（本地演示）')
                    }}
                  >
                    {blocked && targets.includes(key) ? '已屏蔽' : '编辑'}
                  </button>
                </div>
              ))}
            </>
          )}
        </section>
        <p className="muted">
          仅供本地交互演示。开始录制后可收起、展开包裹，再点选商品的「编辑」按钮。
        </p>
        {action && (
          <button className="note" onClick={() => setAction('')}>
            {action}　关闭
          </button>
        )}
      </main>
    </div>
  )
}

function Clock() {
  return <span className="dot" />
}
