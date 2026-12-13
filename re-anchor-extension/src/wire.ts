import type { FingerprintV1, RootHop } from '@re-anchor/matcher'

export type Scope = FingerprintV1['scope']
export type Assertion = {
  kind: 'visible' | 'absent' | 'checked' | 'selected' | 'expanded' | 'loaded' | 'url' | 'value' | 'active'
  css?: string
  value?: string
  scope?: Scope
}
export type Step = {
  id: string
  action: 'click' | 'fill' | 'select' | 'key' | 'hover' | 'scroll' | 'wait'
  intent: string
  locator: FingerprintV1
  value?: string
  after: Assertion[]
  risk: 'read' | 'possibleWrite' | 'unknown'
}
export interface Payload {
  locator?: FingerprintV1
  fingerprint?: FingerprintV1
  cssOnly?: boolean
  enabled?: boolean
  assertion?: Assertion
  token?: string
  action?: Step['action']
  value?: string
}
export type Route = { tab: number; frame: number; documentEpoch: string }
export type Command = Route & { kind: 'command'; requestId: string; method: string; payload?: Payload; routeUnavailable?: boolean }
export type Outbound =
  | { kind: 'ready' }
  | Route & ({ kind: 'hello'; url: string } | { kind: 'gone' }
  | { kind: 'event'; type: string; payload: unknown }
  | { kind: 'result'; requestId: string; ok: boolean; value?: unknown; error?: string })
export type Link = { kind: 'link'; childEpoch: string; origin: string; roots: RootHop[] }
export const randomId = () => crypto.getRandomValues(new Uint32Array(4)).join('-')
export const controlMethods = new Set([
  'capture.start', 'capture.stop', 'capture.pick', 'capture.cancel', 'capture.snapshot',
  'matcher.preview', 'matcher.propose', 'matcher.clear', 'matcher.block', 'replay.locate', 'replay.perform', 'replay.check'
])
