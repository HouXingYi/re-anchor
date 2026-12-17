import { useMemo, useState } from 'react'
import { ArrowLeft, Layers, Scan } from 'lucide-react'
import { Button } from 'antd'
import type { Snapshot } from '../contracts'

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

function frozenDocument(snapshot: Snapshot) {
  if (!snapshot.html || snapshot.html.length > 8_000_000) return
  // Keep stored markup inert until it reaches an isolated document with no network permissions.
  const markup = document.createElement('template')
  markup.innerHTML = snapshot.html
  markup.content
    .querySelectorAll(
      'base,meta,script,link,frame,iframe,object,embed,applet,portal,template,noscript,animate,set',
    )
    .forEach((node) => node.remove())
  const expected = new Set(snapshot.expected)
  for (const node of markup.content.querySelectorAll('*')) {
    for (const name of node.getAttributeNames()) {
      if (
        /^(?:on|src|xlink:|href$|action$|formaction$|autofocus$|contenteditable$|target$|ping$|download$|is$|data-frozen-target$)/i.test(
          name,
        )
      )
        node.removeAttribute(name)
    }
    if (expected.has(node.getAttribute('data-ra-id') ?? ''))
      node.setAttribute('data-frozen-target', '')
  }
  const csp = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <style>body { margin: 16px; } button,input,select,textarea,summary { pointer-events: none; }
    </style></head><body>${markup.innerHTML}
    <style>[data-frozen-target] { outline: 3px solid #3767ef !important; }</style>
    </body></html>`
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
  const [images, showImages] = useState(false)
  const srcDoc = useMemo(() => frozenDocument(snapshot), [snapshot])
  return (
    <section className="frozen" aria-label="页面快照" data-testid="target-snapshot">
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
        {srcDoc && (
          <Button
            className="snapshot-toggle"
            icon={<Scan size={15} />}
            onClick={() => showImages(!images)}
          >
            {images ? '查看冻结页面' : '查看截图'}
          </Button>
        )}
      </div>
      {srcDoc && !images ? (
        <iframe title="采集时的冻结页面" sandbox="" srcDoc={srcDoc} />
      ) : (
        <div className="frozen-images">
          {!srcDoc && <p className="muted">这份快照没有可显示的页面结构。</p>}
          <Images snapshot={snapshot} />
        </div>
      )}
    </section>
  )
}
