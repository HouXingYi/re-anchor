import { useEffect, useState } from 'react'
import { ArrowLeft, Layers, Scan } from 'lucide-react'
import { Button } from 'antd'
import type { Snapshot } from '../contracts'
import { fault, invoke } from '../bridge'
import { Viewport } from '../studio/Viewport'
import { useStudio } from './hooks'
import { Sheet } from './components'

const imageData = (value?: string) =>
  value?.match(/^data:image\/(?:png|jpeg|webp);base64,/i) ? value : undefined

export function Images({ snapshot }: { snapshot: Snapshot }) {
  const { crop, viewport } = snapshot
  return (
    <div className="snapshot">
      {imageData(crop) && (
        <figure>
          <figcaption>目标与周边</figcaption>
          <img src={crop} alt="采集时的目标区域" />
        </figure>
      )}
      {imageData(viewport) && (
        <figure>
          <figcaption>页面视口</figcaption>
          <img src={viewport} alt="采集时的可见页面" />
        </figure>
      )}
      {!imageData(crop) && !imageData(viewport) && <small>这份快照没有截图。</small>}
    </div>
  )
}

export function FrozenView({
  title,
  snapshot,
  close,
}: {
  title: string
  snapshot: Snapshot
  close: () => void
}) {
  const { lock } = useStudio()
  const [problem, error] = useState('')
  const [ready, loaded] = useState(false)
  const [images, showImages] = useState(false)
  useEffect(() => {
    let active = true
    lock(true)
    void invoke('snapshot.show', { snapshot })
      .then(() => {
        if (active) loaded(true)
      })
      .catch((e) => {
        if (active) error(fault(e))
      })
    return () => {
      active = false
      lock(false)
      void invoke('snapshot.hide').catch(() => {})
    }
  }, [snapshot, lock])
  return (
    <div className="frozen layer">
      <div className="toolbar">
        <Button type="text" aria-label="返回" icon={<ArrowLeft size={16} />} onClick={close} />
        <h3 className="flex">
          <Layers size={16} />
          {title}
        </h3>
        <small>
          冻结页面 · {snapshot.expected.length} 个预期目标
          {snapshot.truncated ? ' · 部分内容已截断' : ''}
        </small>
        <Button className="fixture-link" icon={<Scan size={15} />} onClick={() => showImages(true)}>
          查看截图
        </Button>
      </div>
      {problem ? (
        <div className="empty">{problem}</div>
      ) : ready ? (
        <Viewport blocked={images} />
      ) : (
        <div className="empty">正在还原冻结页面…</div>
      )}
      {images && (
        <Sheet title="采集截图" close={() => showImages(false)} width={900}>
          <Images snapshot={snapshot} />
        </Sheet>
      )}
    </div>
  )
}
