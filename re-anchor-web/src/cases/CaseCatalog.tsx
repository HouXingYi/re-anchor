import { Button, Input, Select, Segmented } from 'antd'
import { BookOpenCheck, Search, History, ChevronRight, MousePointer2 } from 'lucide-react'

import { useStudio } from '../shared/hooks'
import { Heading } from '../shared/components'
import { standalone } from '../bridge'

import type { CaseCatalog } from './useCaseCatalog'
import { Expected } from './Report'

interface CatalogProps {
  catalog: CaseCatalog
  pending: boolean
}

export function CaseList({
  catalog,
  pending,
  historyCount,
  openHistory,
  clearReport,
}: CatalogProps & {
  historyCount: number
  openHistory: () => void
  clearReport: () => void
}) {
  const { source, changeSource, keyword, setKeyword, list, selected, selectCase } = catalog
  return (
    <aside className="lab-nav">
      <h2>
        <BookOpenCheck size={18} />
        测试用例集
      </h2>
      <Segmented
        block
        options={[
          { value: 'fixture', label: '内置交互' },
          { value: 'snapshot', label: '现场快照' },
        ]}
        disabled={pending}
        value={source}
        onChange={(v) => {
          changeSource(v as typeof source)
          clearReport()
        }}
      />
      <Input
        placeholder="搜索用例"
        aria-label="搜索用例"
        prefix={<Search size={15} />}
        value={keyword}
        disabled={pending}
        onChange={(e) => setKeyword(e.target.value)}
        allowClear
      />
      <div className="lab-list">
        {list.map((item, i) => (
          <button
            key={item.id}
            aria-pressed={selected?.id === item.id}
            disabled={pending}
            onClick={() => {
              selectCase(item.id)
              clearReport()
            }}
          >
            <small>{String(i + 1).padStart(2, '0')}</small>
            <div>
              <strong>{item.name}</strong>
              <p>{item.description || (item.version && '现场版本 V' + item.version)}</p>
            </div>
            <ChevronRight size={14} />
          </button>
        ))}
        {!list.length && <p className="muted">暂无符合条件的用例</p>}
      </div>
      <Button
        icon={<History size={15} />}
        disabled={!historyCount || pending}
        onClick={openHistory}
      >
        运行记录 · {historyCount}
      </Button>
    </aside>
  )
}

export function CaseDescription({
  catalog,
  pending,
  openPreview,
}: CatalogProps & { openPreview: () => void }) {
  const { switchTo } = useStudio()
  const { builtin, current, selected, versions, changeVersion, keyword } = catalog
  return selected ? (
    <div className="case-detail">
      <Heading
        extra={
          builtin &&
          !standalone && (
            <Button icon={<MousePointer2 size={15} />} disabled={pending} onClick={openPreview}>
              打开模拟页
            </Button>
          )
        }
      >
        验证目标
      </Heading>
      <p>{(!builtin && current?.description) || selected.description || selected.name}</p>
      {!builtin && current && (
        <>
          <div className="line">
            <strong>基准指纹 V1</strong>
            <Select
              aria-label="现场版本"
              disabled={pending}
              value={current.version}
              onChange={changeVersion}
              options={versions.map((s) => ({
                label: '现场 ' + 'V' + s.version,
                value: s.version,
              }))}
            />
          </div>
          <p className="muted">{versions[0]?.fingerprint?.intent}</p>
          <details>
            <summary>核对基准指纹与当前现场</summary>
            <pre>
              {JSON.stringify(
                { base: versions[0]?.fingerprint, sample: current.snapshot },
                null,
                2,
              )}
            </pre>
          </details>
        </>
      )}
      <Heading>独立预期对象</Heading>
      <Expected values={builtin ? selected.expected : current?.expected || []} />
      <p className="muted">
        未列入的对象均应排除。对照业务标识逐项核对，多次命中同一对象也算误命中。
      </p>
      <div className="note">
        {builtin
          ? '独立载入模拟页，分别记录原始 CSS 和完整指纹的结果。'
          : '只核对本机保存的静态局部结构。网络、页面脚本、跨层上下文和交互不可复现，批量运行使用每条用例的最新版。'}
      </div>
      <button className="link" disabled={pending} onClick={() => switchTo('browse')}>
        去浏览与采集
        <ChevronRight size={14} />
      </button>
    </div>
  ) : (
    <div className="empty">
      <BookOpenCheck size={32} />
      <h3>没有可运行的用例</h3>
      <p>
        {keyword ? '请调整搜索条件。' : '在浏览与采集的指纹库中「保存现场」，标注应命中的对象。'}
      </p>
      <Button onClick={() => switchTo('browse')}>去浏览与采集</Button>
    </div>
  )
}
