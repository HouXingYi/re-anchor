/**
 * 本文件职责：安全渲染屏蔽目标采集时留存的页面截图（Images）与隔离沙箱冻结 DOM 快照（FrozenView）。
 * 在界面/业务链路中的位置：位于 src/shared/components/，由策略管理页的「目标详情弹窗」与「打开页面快照」视图调用。
 */

import { useMemo, useState } from 'react'
import { ArrowLeft, Layers, Scan } from 'lucide-react'
import { Button } from 'antd'
import type { Snapshot } from '../../lib/contracts'

/** 仅放行 base64 编码的 png/jpeg/webp Data URL，防止渲染非预期协议或恶意图片地址。 */
const imageData = (value?: string) =>
  value?.match(/^data:image\/(?:png|jpeg|webp);base64,/i) ? value : undefined

/**
 * 展示目标快照中的局部裁剪图（crop）与采集时页面视口图（viewport）。
 *
 * @param props.snapshot 目标采集快照对象
 */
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

/**
 * 将快照中存储的静态 HTML 清洗并组装为无网络、无脚本、无交互副作用的隔离文档字符串。
 * 清洗过程在惰性 <template> 中完成，剥离潜在执行标签与外链/事件属性，并为预期命中的元素打上高亮标记。
 *
 * @param snapshot 目标采集快照对象
 * @returns 可安全喂给无权限 sandbox iframe srcDoc 的完整 HTML 字符串，超限或无 HTML 时返回 undefined
 */
function frozenDocument(snapshot: Snapshot) {
  if (!snapshot.html || snapshot.html.length > 8_000_000) return
  // 借助惰性 template 解析 DOM，确保清洗完毕进入隔离沙箱前不会触发任何资源加载或脚本执行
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
    // 依据采集时记录的稳定节点标识 data-ra-id 还原目标边框高亮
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

/**
 * 冻结页面全屏查看器组件，支持在「沙箱冻结 DOM 页面」与「静态截图」两种视图间切换。
 *
 * @param props.title 目标名称，显示于顶部工具栏
 * @param props.snapshot 包含冻结 HTML、预期命中列表及截图的快照对象
 * @param props.close 返回上一级策略视图的回调
 */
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
