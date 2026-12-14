// All highlights share a single inert, closed shadow tree. Business controls
// never receive ad-hoc classes, inline styles, listeners or disabled flags.
export function overlay() {
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.setAttribute('inert', '')
  host.style.cssText =
    'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;overflow:hidden!important'
  const shadow = host.attachShadow({ mode: 'closed' })
  let watch: Element[] = [],
    preview: Element[] = [],
    hover: Element[] = []
  let queued = false

  function paint() {
    queued = false
    const boxes: HTMLDivElement[] = []
    const draw = (nodes: Element[], color: string) => {
      for (const el of nodes) {
        if (!el.isConnected || el === host) continue
        const { left, top, width, height, bottom, right } = el.getBoundingClientRect()
        if (!width || !height || left > innerWidth || top > innerHeight || bottom < 0 || right < 0)
          continue
        const box = document.createElement('div')
        box.style.cssText =
          'position:absolute;pointer-events:none;box-sizing:border-box;border-radius:4px;border:2px solid ' +
          color +
          ';background:' +
          color +
          '20'
        Object.assign(box.style, {
          left: left + 'px',
          top: top + 'px',
          width: width + 'px',
          height: height + 'px',
        })
        boxes.push(box)
      }
    }
    draw(preview, '#1672de')
    draw(watch, '#dd473f')
    draw(hover, '#16ab8e')
    shadow.replaceChildren(...boxes)
    if (watch.length || preview.length || hover.length) {
      if (!host.isConnected) document.documentElement?.append(host)
    } else host.remove()
  }
  function update() {
    if (!queued && (host.isConnected || watch.length || preview.length || hover.length)) {
      queued = true
      requestAnimationFrame(paint)
    }
  }
  for (const event of ['scroll', 'resize', 'transitionend', 'animationend'])
    addEventListener(event, update, true)
  return {
    host,
    update,
    watch(nodes: Element[]) {
      watch = nodes
      update()
    },
    preview(nodes: Element[]) {
      preview = nodes
      update()
    },
    hover(node?: Element) {
      hover = node ? [node] : []
      update()
    },
  }
}
