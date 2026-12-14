import { compile, createDOMAdapter, sdkVersion, type DomRoot, type Plan } from '@re-anchor/matcher'
import { requiresLogin } from './auth'
import { replayer } from './actions'
import { check } from './assertions'
import { documentChannel } from './channel'
import { describe, snapshot } from './evidence'
import { localRoot } from './anchors'
import { overlay } from './overlay'
import { recorder } from './recorder'
import { propose } from './proposal'
import { randomId, type Command, type Payload } from './wire'

const documentEpoch = randomId()
const adapter = createDOMAdapter(document, { epoch: documentEpoch })
const display = overlay()
const replay = replayer(adapter)
const { report, scope } = documentChannel(documentEpoch, run)
const recording = recorder(report, scope, display.hover, adapter)
let blocked: Plan | undefined
let release: (() => void) | undefined
let previewActive = false
let revision = 0

function affectsPage(record: MutationRecord) {
  // 忽略自身高亮层的挂载、卸载和属性变化，避免预览使自己失效。
  if (record.target === display.host) return false
  if (record.type !== 'childList') return true
  return [...record.removedNodes, ...record.addedNodes].some((node) => node !== display.host)
}

function invalidate(records: MutationRecord[]) {
  if (!records.some(affectsPage)) return
  revision++
  display.update()
  if (previewActive) {
    previewActive = false
    display.preview([])
    report('matcher.stale', { documentEpoch, contextRevision: revision })
  }
}
const monitor = new MutationObserver(invalidate)
const watch = (root: DomRoot) =>
  monitor.observe(root, { subtree: true, childList: true, attributes: true, characterData: true })
watch(document)

function preview(payload: Payload) {
  const plan = compile(payload.fingerprint!)
  const result = adapter.query(plan, payload.cssOnly ? 'css' : 'verify')
  const evidence = describe(result, adapter, plan.bundle)
  monitor.disconnect()
  watch(document)
  if (plan.bundle.scope.roots.length) {
    try {
      localRoot(plan.bundle.scope, watch)
    } catch {
      /* SDK 已在结果中标明不可达根。 */
    }
  }
  previewActive = true
  display.preview(evidence.nodes)
  return { ...evidence.report, contextRevision: revision }
}

function setBlocking(payload: Payload) {
  const plan = payload.enabled ? compile(payload.fingerprint!) : undefined
  release?.()
  release = undefined
  display.watch([])
  blocked = plan
  if (plan)
    release = adapter.observe(plan, (delta) => {
      const { nodes, report: result } = describe(delta.current, adapter, plan.bundle)
      display.watch(nodes)
      report('matcher.changed', {
        ...result,
        added: delta.added.length,
        removed: delta.removed.length,
      })
    })
  return { enabled: !!plan }
}

function authenticationRequired(method: string) {
  replay.revoke()
  previewActive = false
  display.preview([])
  if (method === 'replay.check') return { passed: false, reason: 'AUTH_EXPIRED' }
  if (method === 'matcher.propose') return { candidates: [] }
  if (method === 'capture.snapshot') throw Error('AUTH_EXPIRED')
  return {
    decision: 'unavailable',
    reasonCode: 'AUTH_EXPIRED',
    count: 0,
    source: 'none',
    conflicts: [],
    missingUnits: [],
    targets: [],
    documentEpoch,
    contextRevision: revision,
    sdkVersion,
  }
}

function run(command: Command) {
  if (command.documentEpoch !== documentEpoch) throw Error('STALE_DOCUMENT')
  const payload = command.payload ?? {}
  if (
    [
      'replay.locate',
      'replay.check',
      'matcher.preview',
      'matcher.propose',
      'capture.snapshot',
    ].includes(command.method) &&
    requiresLogin(payload.locator?.scope ?? payload.fingerprint?.scope ?? payload.assertion?.scope)
  ) {
    return authenticationRequired(command.method)
  }
  if (command.routeUnavailable) throw Error('ROOT_UNAVAILABLE')
  switch (command.method) {
    case 'capture.start':
      recording.start()
      break
    case 'capture.stop':
      recording.stop()
      break
    case 'capture.pick':
      recording.pick()
      break
    case 'capture.cancel':
      recording.cancel()
      break
    case 'capture.snapshot':
      return snapshot(payload.fingerprint!)
    case 'matcher.propose':
      return propose(payload.fingerprint!, adapter)
    case 'matcher.preview':
      return preview(payload)
    case 'matcher.clear':
      previewActive = false
      display.preview([])
      monitor.disconnect()
      watch(document)
      break
    case 'matcher.block':
      return setBlocking(payload)
    case 'replay.locate':
      return replay.locate(payload)
    case 'replay.perform':
      return replay.perform(payload)
    case 'replay.check':
      if (!payload.assertion) throw Error('INVALID_ASSERTION')
      return check(payload.assertion)
    default:
      throw Error('UNKNOWN_METHOD')
  }
  return { ok: true }
}

for (const type of [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'touchstart',
  'touchend',
  'click',
  'auxclick',
  'dblclick',
  'contextmenu',
  'keydown',
  'keyup',
  'beforeinput',
  'submit',
]) {
  addEventListener(
    type,
    (event) => {
      const path = event.composedPath()
      const target = path.find((node) => node instanceof Element)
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
    },
    { capture: true, passive: false },
  )
}
