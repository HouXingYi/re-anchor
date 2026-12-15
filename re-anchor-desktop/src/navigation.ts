import type { HandlerDetails, WebContents } from 'electron'
import { address } from './common'

const activationLifetimeMs = 500
type Link = Pick<HandlerDetails, 'url' | 'referrer'>
interface NavigationPolicy {
  canFollow: () => boolean
}
function foregroundLink(details: HandlerDetails): Link | undefined {
  if (details.postBody || details.disposition !== 'foreground-tab') return
  // A name alone does not make a foreground tab a popup. Chromium resolves existing
  // frames before this callback, and reports actual windows through disposition.
  if (details.features.split(',').some((item) => !/^(?:noopener|noreferrer)?$/i.test(item.trim())))
    return
  try {
    return { url: address(details.url), referrer: details.referrer }
  } catch {
    return
  }
}

export function installNavigation(contents: WebContents, policy: NavigationPolicy) {
  let nativeUntil = 0
  function clearActivation() {
    nativeUntil = 0
  }
  function arm() {
    nativeUntil = policy.canFollow() ? performance.now() + activationLifetimeMs : 0
  }
  const guard = (event: Electron.Event<{ url: string }>) => {
    try {
      address(event.url)
    } catch {
      event.preventDefault()
    }
  }
  contents.on('will-navigate', guard)
  contents.on('will-redirect', guard)
  contents.on('blur', clearActivation)
  contents.on('did-start-navigation', ({ isMainFrame }) => {
    if (isMainFrame) clearActivation()
  })
  contents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') clearActivation()
    if (mouse.type === 'mouseUp' && mouse.button === 'left') arm()
  })
  contents.on('before-input-event', (_event, input) => {
    const enter = input.type === 'keyDown' && input.key === 'Enter'
    const space = input.type === 'keyUp' && input.key === ' '
    if (!input.isAutoRepeat && (enter || space)) arm()
  })

  function handleRequest(link: Link | undefined) {
    const native = performance.now() < nativeUntil
    clearActivation()
    if (!native || !link || !policy.canFollow()) return
    const source = contents.getURL()
    setImmediate(() => {
      if (contents.isDestroyed() || !policy.canFollow() || contents.getURL() !== source) return

      void follow(link).catch(() => {
        // Chromium displays load errors. A later navigation can also supersede this one.
      })
    })
  }

  function follow(link: Link) {
    return contents.loadURL(link.url, { httpReferrer: link.referrer })
  }

  contents.setWindowOpenHandler((details) => {
    handleRequest(foregroundLink(details))
    return { action: 'deny' }
  })
}
