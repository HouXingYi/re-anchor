import { createDOMAdapter, sdkVersion } from '@re-anchor/matcher'
import { requiresLogin } from './auth'
import { documentChannel } from './channel'
import { snapshot } from './evidence'
import { previewSession } from './preview'
import { overlay } from './overlay'
import { picker } from './picker'
import { policyGuards } from './guards'
import { randomId, type Command } from './wire'

const documentEpoch = randomId()
const adapter = createDOMAdapter(document, { epoch: documentEpoch })
const display = overlay()
const { report, scope, refreshFrames, frameViews } = documentChannel(
  documentEpoch,
  run,
  revoke,
  (node) => guards.blocked(node),
  (covered) => guards.frameCover(covered),
)
const guards = policyGuards(adapter, display, report, refreshFrames)
const selection = picker(
  documentEpoch,
  report,
  scope,
  display.hover,
  adapter,
  guards.blocked,
  guards.policyBlocked,
)
const previews = previewSession(adapter, display, (contextRevision) => {
  report('matcher.stale', { documentEpoch, contextRevision })
})

function revoke() {
  previews.clear()
  selection.cancel()
  guards.preview()
}

function authenticationRequired(method: string) {
  revoke()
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
    contextRevision: previews.revision(),
    sdkVersion,
  }
}

function run(command: Command) {
  if (command.documentEpoch !== documentEpoch) throw Error('STALE_DOCUMENT')
  const payload = command.payload ?? {}
  if (
    ['matcher.preview', 'capture.snapshot'].includes(command.method) &&
    requiresLogin(payload.fingerprint?.scope)
  )
    return authenticationRequired(command.method)
  switch (command.method) {
    case 'capture.discover':
      return {
        ...selection.discover(payload.intent, payload.explore, payload.id, payload.referenceId),
        frames: frameViews(),
      }
    case 'capture.resolve':
      return selection.resolve(
        payload.groups ?? [],
        payload.intent ?? '',
        payload.selectedLayerId,
        payload.referenceId,
      )
    case 'capture.hint':
      selection.hint(payload.enabled ? payload.id : undefined)
      break
    case 'capture.layer':
      return selection.layer(payload.id ?? '')
    case 'capture.attested':
      return selection.attested(payload.id ?? '', payload.fingerprint)
    case 'matcher.previewGroup': {
      const fingerprints = payload.fingerprints ?? []
      if (fingerprints.some((fp) => requiresLogin(fp.scope)))
        return { results: fingerprints.map(() => authenticationRequired(command.method)) }
      return previews.previewGroup(fingerprints)
    }
    case 'capture.pick':
      selection.pick()
      break
    case 'capture.stop':
    case 'capture.cancel':
      selection.cancel()
      break
    case 'capture.snapshot':
      return snapshot(adapter, payload.fingerprint, selection.selected())
    case 'matcher.preview':
      return previews.preview(payload)
    case 'matcher.clear':
      previews.clear()
      guards.preview()
      break
    case 'matcher.block':
      return guards.preview(payload.enabled ? payload.fingerprint : undefined, payload.mode)
    case 'policy.apply':
      guards.apply(payload.targets ?? [])
      break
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
  'dragstart',
  'drop',
  'paste',
]) {
  addEventListener(
    type,
    (event) => {
      const path = event.composedPath()
      const target = path.find((node) => node instanceof Element)
      if (!target) return
      if (selection.picking() && event instanceof KeyboardEvent && event.key === 'F8') {
        selection.handle(event, target)
        return
      }
      if (
        guards.intercept(event, path) &&
        !(event instanceof KeyboardEvent && ['Escape', 'Tab'].includes(event.key))
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (['click', 'auxclick', 'keydown', 'contextmenu', 'submit'].includes(type))
          report('matcher.blocked', { type, documentEpoch })
        return
      }
      selection.handle(event, target)
    },
    { capture: true, passive: false },
  )
}
