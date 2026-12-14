import type { DomRoot, RootHop } from '@re-anchor/matcher'
import { anchor, shadowPath } from './anchors'
import type { Command, Scope } from './wire'

// 只通过 postMessage 发现框架关系，命令和页面证据都通过独立扩展端口传输。
function frameFor(source: MessageEventSource, root: DomRoot): HTMLIFrameElement | undefined {
  for (const frame of root.querySelectorAll('iframe'))
    if (frame.contentWindow === source) return frame
  for (const el of root.querySelectorAll('*'))
    if (el.shadowRoot) {
      const found = frameFor(source, el.shadowRoot)
      if (found) return found
    }
}

export function documentChannel(documentEpoch: string, run: (command: Command) => unknown) {
  let port: chrome.runtime.Port | undefined
  let scope: Scope | undefined
  function send(message: object) {
    try {
      port?.postMessage(message)
    } catch {
      /* 断线后由 onDisconnect 重新连接。 */
    }
  }
  function report(type: string, payload: unknown) {
    send({ kind: 'event', type, payload })
  }

  addEventListener(
    'message',
    (event) => {
      if (
        !event.source ||
        event.data?.channel !== 're-anchor:link' ||
        typeof event.data.childEpoch !== 'string' ||
        !event.origin.match(/^https?:\/\//)
      )
        return
      const frame = frameFor(event.source, document)
      if (!frame) return
      try {
        const roots: RootHop[] = [
          ...shadowPath(frame),
          {
            kind: 'frame',
            host: { css: anchor(frame) },
            origin: event.origin,
            pathHint: String(event.data.path || '/'),
          },
        ]
        send({ kind: 'link', childEpoch: event.data.childEpoch, origin: event.origin, roots })
      } catch {
        /* ambiguous frame hosts remain unavailable */
      }
    },
    true,
  )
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
        if (message.requestId)
          send({ kind: 'result', requestId: message.requestId, ok: true, value })
      } catch (error) {
        if (message.requestId)
          send({
            kind: 'result',
            requestId: message.requestId,
            ok: false,
            error: error instanceof Error ? error.message : 'COMMAND_FAILED',
          })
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
      const link = () =>
        parent.postMessage(
          { channel: 're-anchor:link', childEpoch: documentEpoch, path: location.pathname },
          '*',
        )
      link()
      retry = setInterval(link, 500)
    }
  }
  connect()
  return { report, scope: () => scope }
}
