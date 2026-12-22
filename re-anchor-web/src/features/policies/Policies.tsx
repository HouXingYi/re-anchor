/**
 * 本文件职责：实现「访问策略」工作区主界面，左侧提供策略搜索与切换列表，右侧展示选中策略的启停、规则分组、目标详情及全屏冻结页面快照查看器。
 * 在界面/业务链路中的位置：位于 src/features/policies/，当顶部导航切换到 policies 工作区时由 Studio 直接渲染。
 */

import { useState } from 'react'
import { Button, Input } from 'antd'
import { Globe2, MousePointerClick, Plus, Search, ShieldCheck } from 'lucide-react'
import type { Detail } from '../../lib/contracts'
import { useStudio } from '../../shared/hooks/useStudio'
import { FrozenView } from '../../shared/components/FrozenView'
import { Editor, type EditorState } from './components/Editor'
import { Remove, Toggle } from './components/PolicyControls'
import { RuleGroup } from './components/RuleGroup'
import { TargetInfo } from './components/TargetInfo'

/**
 * 访问策略管理工作区主组件。
 *
 * 状态流转说明：
 * - 初始化默认选中从采集页带入的 `destination.policyId`（若不存在则回退为筛选列表首项）；
 * - 支持新建/重命名/删除策略与网址规则，通过 Editor 弹窗统一承载；
 * - 点击具体目标可打开 TargetInfo 详情弹窗，并可进一步切入全屏 FrozenView 检视采集时的冻结 DOM 与截图。
 */
export function Policies() {
  const { data, switchTo, destination } = useStudio()
  const [id, select] = useState(destination.policyId)
  const [query, search] = useState('')
  const [editor, edit] = useState<EditorState>()
  const [detail, inspect] = useState<Detail>()
  const [frozen, showFrozen] = useState(false)
  const list = data.policies.filter((policy) =>
    policy.name.toLowerCase().includes(query.toLowerCase()),
  )
  const policy = list.find((p) => p.id === id) || list[0]
  const rules = policy ? data.rules.filter((r) => r.policyId === policy.id) : []
  if (detail && frozen)
    return (
      <FrozenView title={detail.name} snapshot={detail.snapshot} close={() => showFrozen(false)} />
    )
  return (
    <div className="manager">
      <aside className="surface sidebar">
        <header className="line">
          <h2>
            <ShieldCheck size={17} />
            访问策略
          </h2>
          <Button
            size="small"
            icon={<Plus size={14} />}
            data-testid="new-policy"
            onClick={() => {
              search('')
              edit({ kind: 'policies' })
            }}
          >
            新建
          </Button>
        </header>
        <Input
          allowClear
          prefix={<Search size={15} />}
          placeholder="搜索策略"
          aria-label="搜索策略"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div className="scroller">
          {list.map((p) => (
            <button
              className="side-item"
              aria-pressed={p.id === policy?.id}
              key={p.id}
              onClick={() => select(p.id)}
            >
              <strong>{p.name}</strong>
              <small>{data.rules.filter((r) => r.policyId === p.id).length} 条网址规则</small>
              <span className={p.enabled ? 'good' : ''}>{p.enabled ? '已启用' : '已停用'}</span>
            </button>
          ))}
        </div>
      </aside>
      <section className="surface manager-main">
        {policy ? (
          <>
            <header className="line">
              <div className="flex">
                <h1>{policy.name}</h1>
                <p className="muted">
                  {policy.enabled
                    ? '匹配网址时优先屏蔽整页，其他规则按目标生效。保存的修改立即生效。'
                    : '此策略已停用。启用后，整页规则和已开启的元素目标将生效。'}
                </p>
              </div>
              <div className="actions policy-actions">
                <Toggle policy={policy} />
                <Button size="small" onClick={() => edit({ kind: 'policies', item: policy })}>
                  重命名
                </Button>
                <Remove kind="policies" item={policy} />
              </div>
            </header>
            <div className="line">
              <h2>
                网址规则 <small>{rules.length} 条</small>
              </h2>
              <div className="actions">
                <Button
                  icon={<Plus size={15} />}
                  onClick={() => edit({ kind: 'rules', policyId: policy.id })}
                >
                  新建规则
                </Button>
                <Button
                  type="primary"
                  icon={<MousePointerClick size={15} />}
                  onClick={() => switchTo('browse', { policyId: policy.id })}
                >
                  去采集
                </Button>
              </div>
            </div>
            {rules.length ? (
              rules.map((rule) => (
                <RuleGroup
                  key={rule.id}
                  rule={rule}
                  policyEnabled={policy.enabled}
                  edit={edit}
                  inspect={inspect}
                />
              ))
            ) : (
              <div className="empty">
                <Globe2 size={30} />
                <strong>新建网址规则可直接屏蔽整页，也可以采集元素</strong>
                <p>采集时，AI 可推荐当前页面的完整网址正则。</p>
              </div>
            )}
          </>
        ) : (
          <div className="empty">
            <ShieldCheck size={32} />
            <h2>{query ? '没有匹配的策略' : '把需要屏蔽的目标放在同一条策略下'}</h2>
            {query ? (
              <Button onClick={() => search('')}>清空搜索</Button>
            ) : (
              <>
                <p>每条策略可以包含多个网址规则。规则下的目标可以独立启停。</p>
                <div className="actions">
                  <Button type="primary" onClick={() => edit({ kind: 'policies' })}>
                    新建访问策略
                  </Button>
                  <Button onClick={() => switchTo('browse')}>从页面采集</Button>
                </div>
              </>
            )}
          </div>
        )}
      </section>
      {editor && <Editor state={editor} close={() => edit(undefined)} created={select} />}
      {detail && (
        <TargetInfo
          target={detail}
          close={() => inspect(undefined)}
          view={() => showFrozen(true)}
        />
      )}
    </div>
  )
}
