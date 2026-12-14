import type { Command, Outbound } from './wire'

declare global {
  interface Window {
    reAnchorRelay: { listen(cb: (command: Command) => void): void; report(message: Outbound): void }
  }
}

const bridge = window.reAnchorRelay
let port: chrome.runtime.Port | undefined
function connect() {
  port = chrome.runtime.connect({ name: 'relay' })
  port.onMessage.addListener((message: Outbound) => {
    if (['hello', 'gone', 'event', 'result'].includes(message.kind)) bridge.report(message)
  })
  port.onDisconnect.addListener(() => {
    port = undefined
    setTimeout(connect, 400)
  })
  bridge.report({ kind: 'ready' })
}
bridge.listen((command) => {
  if (command.kind !== 'command') return
  if (port) port.postMessage(command)
  else bridge.report({ ...command, kind: 'result', ok: false, error: 'RELAY_DISCONNECTED' })
})
connect()
