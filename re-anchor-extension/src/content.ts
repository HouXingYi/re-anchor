import { compile, createDOMAdapter, sdkVersion, type DomRoot, type Plan, type RootHop } from '@re-anchor/matcher'
import { requiresLogin } from './auth'
import { check, localRoot, replayer } from './actions'
import { describe, snapshot } from './evidence'
import { anchor, shadowPath } from './locator'
import { overlay } from './overlay'
import { recorder } from './recorder'
import { propose } from './strategies'
import { randomId, type Command, type Scope } from './wire'

const documentEpoch = randomId()
const adapter = createDOMAdapter(document, { epoch: documentEpoch })
const display = overlay()
const replay = replayer(adapter)
let port: chrome.runtime.Port | undefined
let scope: Scope | undefined
let blocked: Plan | undefined
let release: (() => void) | undefined
let previewActive = false, revision = 0
function send(message: object) {
  try { port?.postMessage(message) } catch { /* reconnect in onDisconnect */ }
}
function report(type: string, payload: unknown) {
  send({ kind: 'event', type, payload })
}
const recording = recorder(report, () => scope, display.hover, adapter)

function invalidate(records: MutationRecord[]) {
  if (!records.some(record => record.target !== display.host && (record.type !== 'childList' ||
      [...record.removedNodes, ...record.addedNodes].some(node => node !== display.host)))) return
  revision++
  display.update()
  if (previewActive) {
    previewActive = false
    display.preview([])
    report('matcher.stale', { documentEpoch, contextRevision: revision })
  }
}
const monitor = new MutationObserver(invalidate)
const watch = (root: DomRoot) => monitor.observe(root, { subtree: true, childList: true, attributes: true, characterData: true })
watch(document)

function run(command: Command) {
  if (command.documentEpoch !== documentEpoch) throw Error('STALE_DOCUMENT')
  const payload = command.payload ?? {}
  if (['replay.locate', 'replay.check', 'matcher.preview', 'matcher.propose', 'capture.snapshot'].includes(command.method) &&
      requiresLogin(payload.locator?.scope ?? payload.fingerprint?.scope ?? payload.assertion?.scope)) {
    replay.revoke()
    previewActive = false
    display.preview([])
    if (command.method === 'replay.check') return { passed: false, reason: 'AUTH_EXPIRED' }
    if (command.method === 'matcher.propose') return { candidates: [] }
    if (command.method === 'capture.snapshot') throw Error('AUTH_EXPIRED')
    return { decision: 'unavailable', reasonCode: 'AUTH_EXPIRED', count: 0, source: 'none',
      conflicts: [], missingUnits: [], targets: [], documentEpoch, contextRevision: revision, sdkVersion }
  }
  if (command.routeUnavailable) throw Error('ROOT_UNAVAILABLE')
  switch (command.method) {
    case 'capture.start': recording.start(); break
    case 'capture.stop': recording.stop(); break
    case 'capture.pick': recording.pick(); break
    case 'capture.cancel': recording.cancel(); break
    case 'capture.snapshot': return snapshot(payload.fingerprint!)
    case 'matcher.propose': return propose(payload.fingerprint!, adapter)
    case 'matcher.preview': {
      const plan = compile(payload.fingerprint!)
      const result = adapter.query(plan, payload.cssOnly ? 'css' : 'verify')
      const evidence = describe(result, adapter, plan.bundle)
      monitor.disconnect()
      watch(document)
      if (plan.bundle.scope.roots.length) {
        try { localRoot(plan.bundle.scope, watch) } catch { /* unavailable root reported by the matcher */ }
      }
      previewActive = true
      display.preview(evidence.nodes)
      return { ...evidence.report, contextRevision: revision }
    }
    case 'matcher.clear':
      previewActive = false
      display.preview([])
      monitor.disconnect()
      watch(document)
      break
    case 'matcher.block': {
      const plan = payload.enabled ? compile(payload.fingerprint!) : undefined
      release?.()
      release = undefined
      display.watch([])
      blocked = plan
      if (plan) release = adapter.observe(plan, delta => {
        const { nodes, report: result } = describe(delta.current, adapter, plan.bundle)
        display.watch(nodes)
        report('matcher.changed', { ...result, added: delta.added.length, removed: delta.removed.length })
      })
      return { enabled: !!plan }
    }
    case 'replay.locate': return replay.locate(payload)
    case 'replay.perform': return replay.perform(payload)
    case 'replay.check':
      if (!payload.assertion) throw Error('INVALID_ASSERTION')
      return check(payload.assertion)
    default: throw Error('UNKNOWN_METHOD')
  }
  return { ok: true }
}

for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend',
  'click', 'auxclick', 'dblclick', 'contextmenu', 'keydown', 'keyup', 'beforeinput', 'submit']) {
  addEventListener(type, event => {
    const path = event.composedPath()
    const target = path.find(node => node instanceof Element)
    if (!target) return
    if (!recording.picking() && blocked && adapter.checkTarget(blocked, path) === 'match') {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (['click', 'auxclick', 'keydown', 'contextmenu', 'submit'].includes(type)) {
        report('matcher.blocked', { type, documentEpoch })
      }
      return
    }
    recording.handle(event, target)
  }, { capture: true, passive: false })
}

// Frames exchange a one-way discovery nonce only. No command or DOM data
// crosses postMessage. Match the source window locally; the worker checks the
// tab, origin and epoch against authenticated extension ports.
function frameFor(source: MessageEventSource, root: DomRoot): HTMLIFrameElement | undefined {
  for (const frame of root.querySelectorAll('iframe')) if (frame.contentWindow === source) return frame
  for (const el of root.querySelectorAll('*')) if (el.shadowRoot) {
    const found = frameFor(source, el.shadowRoot)
    if (found) return found
  }
}
addEventListener('message', event => {
  if (!event.source || event.data?.channel !== 're-anchor:link' ||
      typeof event.data.childEpoch !== 'string' || !event.origin.match(/^https?:\/\//)) return
  const frame = frameFor(event.source, document)
  if (!frame) return
  try {
    const roots: RootHop[] = [...shadowPath(frame), {
      kind: 'frame', host: { css: anchor(frame) }, origin: event.origin, pathHint: String(event.data.path || '/')
    }]
    send({ kind: 'link', childEpoch: event.data.childEpoch, origin: event.origin, roots })
  } catch { /* ambiguous frame hosts remain unavailable */ }
}, true)
function connect() {
  const channel = chrome.runtime.connect({ name: 'document' })
  port = channel
  scope = undefined
  let retry: ReturnType<typeof setInterval> | undefined
  channel.onMessage.addListener((message: Command | { kind: 'bind'; scope: Scope }) => {
    if (message.kind === 'bind') {
      scope = message.scope
      clearInterval(retry)
      return
    }
    if (message.kind !== 'command') return
    try {
      const value = run(message)
      if (message.requestId) send({ kind: 'result', requestId: message.requestId, ok: true, value })
    } catch (error) {
      if (message.requestId) send({ kind: 'result', requestId: message.requestId, ok: false,
        error: error instanceof Error ? error.message : 'COMMAND_FAILED' })
    }
  })
  channel.onDisconnect.addListener(() => {
    clearInterval(retry)
    scope = undefined
    port = undefined
    if (chrome.runtime?.id) setTimeout(connect, 300)
  })
  send({ kind: 'hello', documentEpoch })
  if (window !== parent) {
    const link = () => parent.postMessage({ channel: 're-anchor:link', childEpoch: documentEpoch, path: location.pathname }, '*')
    link()
    retry = setInterval(link, 500)
  }
}
connect()
