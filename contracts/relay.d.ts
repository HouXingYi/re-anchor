// The extension and Electron compile against the same document and message identities.
export type Route = { tab: number; frame: number; documentEpoch: string }

export type Outbound =
  | { kind: 'ready' }
  | (Route &
      (
        | { kind: 'hello'; url: string }
        | { kind: 'gone' }
        | { kind: 'event'; type: string; payload: unknown }
        | { kind: 'result'; requestId: string; ok: boolean; value?: unknown; error?: string }
      ))
