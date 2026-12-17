import type { Route } from '../../contracts/relay'
import type { Target, Mask, IndexedElement, TargetGroup } from '../../contracts/policy'
export type { Outbound, Route } from '../../contracts/relay'
import type { FingerprintV1, RootHop } from '@re-anchor/matcher'

export type Scope = FingerprintV1['scope']
export type ElementGroup = TargetGroup
export type DiscoveredElement = IndexedElement
export const elementLimit = 300
export const targetLimit = 32

/** 超限才排序，优先给出用户提到的控件和分区，保留相对 DOM 顺序。 */
export function shortlist(
  items: DiscoveredElement[],
  intent: string,
  preferredId?: string,
  referenceId?: string,
) {
  if (items.length <= elementLimit) return items
  const query = intent.toLocaleLowerCase()
  const priority = (item: DiscoveredElement) => {
    if (item.id === preferredId || item.id === referenceId) return 4
    const label = item.name
      .toLocaleLowerCase()
      .split(/[（(]|\s+\d/)[0]
      .trim()
    if (label && query.includes(label)) return 3
    if (
      item.region &&
      item.region
        .split(' / ')
        .some((region) => region && query.includes(region.toLocaleLowerCase()))
    )
      return 2
    if (item.rect.y < 0 || item.rect.y >= 1000) return 0
    return item.kind === 'region' ? 1.5 : 1
  }
  const ranked = items
    .map((item) => ({ item, rank: priority(item) }))
    .sort((a, b) => b.rank - a.rank)
  const selected = new Set(ranked.slice(0, elementLimit).map((entry) => entry.item.id))
  // 单文档与跨框架预算都可能滤掉父级，退到最近的保留区域，绝不发送悬空编号。
  const parents = new Map(items.map((item) => [item.id, item.parentId]))
  return items
    .filter((item) => selected.has(item.id))
    .map((item) => {
      let id = item.parentId
      while (id && !selected.has(id)) id = parents.get(id)
      return id === item.parentId ? item : { ...item, parentId: id }
    })
}
// 仅用于扩展内路由。文档重载后旧编号必须失效。
export const documentPrefix = (epoch: string) =>
  'e' +
  epoch
    .split('-')
    .slice(0, 2)
    .map((n) => Number(n).toString(36))
    .join('_') +
  '_'
export type Guard = Pick<Target, 'id' | 'revision' | 'mask' | 'enabled'> & {
  fingerprint: FingerprintV1
}
export interface Payload {
  explore?: boolean
  id?: string
  selectedLayerId?: string
  referenceId?: string
  groups?: ElementGroup[]
  intent?: string
  fingerprints?: FingerprintV1[]
  fingerprint?: FingerprintV1
  enabled?: boolean
  mode?: Mask
  targets?: Guard[]
  url?: string
}
export type Command = Route & {
  kind: 'command'
  requestId: string
  method: string
  payload?: Payload
}
export type Link = {
  kind: 'link'
  childEpoch: string
  origin: string
  roots: RootHop[]
  x: number
  y: number
}
export const randomId = () => crypto.getRandomValues(new Uint32Array(4)).join('-')
export const controlMethods = new Set([
  'capture.discover',
  'capture.resolve',
  'capture.layer',
  'capture.attested',
  'capture.hint',
  'matcher.previewGroup',
  'capture.pick',
  'capture.stop',
  'capture.cancel',
  'capture.snapshot',
  'matcher.preview',
  'matcher.clear',
  'matcher.block',
  'policy.apply',
])
