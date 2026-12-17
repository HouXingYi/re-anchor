import type { CaptureAttestation, ResolutionIssue, SelectionHint } from '../../contracts/policy'
import type { FingerprintV1 } from '@re-anchor/matcher'
import { address, findFrame, peers, scopeOf, type Peer } from './routes'
import {
  documentPrefix,
  elementLimit,
  shortlist,
  targetLimit,
  type Command,
  type DiscoveredElement,
  type ElementGroup,
  type Payload,
} from './wire'

type Request = <T>(to: Peer, method: string, payload: Payload) => Promise<T>
type Discovered = {
  elements: DiscoveredElement[]
  frames: { epoch: string; x: number; y: number }[]
  truncated: boolean
  selection?: SelectionHint
  reference?: SelectionHint
}
type Resolved = { picks: ElementGroup[]; unresolved: string[]; issues?: ResolutionIssue[] }

function inTab(from: Peer) {
  return [...peers.values()].filter((peer) => peer.tab === from.tab && scopeOf(peer))
}

function owner(from: Peer, id: string) {
  const found = inTab(from).filter((peer) => id.startsWith(documentPrefix(peer.documentEpoch)))
  return found.length === 1 ? found[0] : undefined
}

async function discover(
  from: Peer,
  request: Request,
  intent = '',
  explore = false,
  layerId?: string,
  referenceId?: string,
) {
  const documents = inTab(from).sort((a, b) => a.frame - b.frame)
  const selected = typeof layerId === 'string' ? owner(from, layerId) : undefined
  const referenceOwner = typeof referenceId === 'string' ? owner(from, referenceId) : undefined
  const pages = await Promise.all(
    documents.map(async (peer): Promise<Discovered> => {
      try {
        const result = await request<Discovered>(peer, 'capture.discover', {
          intent,
          explore,
          ...(peer === selected && { id: layerId }),
          ...(peer === referenceOwner && { referenceId }),
        })
        if (!scopeOf(peer)) throw Error('DOCUMENT_GONE')
        return result
      } catch (error) {
        if (peer === from) throw error
        return { elements: [], frames: [], truncated: true }
      }
    }),
  )
  const views = new Map(
    pages.flatMap((page) => page.frames.map((frame) => [frame.epoch, frame] as const)),
  )
  let selection: SelectionHint | undefined
  let reference: SelectionHint | undefined
  const elements: DiscoveredElement[] = []
  frame: for (const [i, page] of pages.entries()) {
    let x = 0,
      y = 0
    for (let frame = documents[i]; frame.parent; frame = frame.parent) {
      const view = views.get(frame.documentEpoch)
      if (!view) continue frame
      x += view.x
      y += view.y
    }
    for (const { rect } of page.elements) {
      rect.x += Math.round(x)
      rect.y += Math.round(y)
    }
    const offset = (hint: SelectionHint) => ({
      ...hint,
      rect: { ...hint.rect, x: hint.rect.x + Math.round(x), y: hint.rect.y + Math.round(y) },
    })
    if (documents[i] === selected && page.selection) selection = offset(page.selection)
    if (documents[i] === referenceOwner && page.reference) reference = offset(page.reference)
    elements.push(...page.elements)
  }
  return {
    elements: shortlist(elements, intent, selection?.id, reference?.id),
    truncated: elements.length > elementLimit || pages.some((page) => page.truncated),
    ...(selection && { selection }),
    ...(reference && { reference }),
  }
}

async function resolve(
  from: Peer,
  groups: ElementGroup[],
  intent: string,
  request: Request,
  selectedLayerId?: string,
  referenceId?: string,
) {
  if (
    groups.length > targetLimit ||
    groups.reduce((total, group) => total + group.ids.length, 0) > elementLimit
  )
    throw Error('INVALID_SELECTION')
  const destinations = new Map<Peer, Map<ElementGroup, string[]>>()
  const unresolved = new Set<string>()
  const order = new Map<string, number>()
  for (const group of groups) {
    if (!group.ids.length) unresolved.add(group.name)
    for (const id of group.ids) {
      if (order.has(id)) throw Error('DUPLICATE_ELEMENT')
      order.set(id, order.size)
      const peer = owner(from, id)
      if (!peer) {
        unresolved.add(group.name)
        continue
      }
      const parts = destinations.get(peer) ?? new Map<ElementGroup, string[]>()
      destinations.set(peer, parts)
      const ids = parts.get(group) ?? []
      ids.push(id)
      parts.set(group, ids)
    }
  }
  if (referenceId) {
    const source = owner(from, referenceId)
    if (!source || destinations.size !== 1 || !destinations.has(source))
      throw Error('STALE_REFERENCE')
  }
  // A group split across frames or containing a missing ID cannot expand a local card.
  const selected =
    typeof selectedLayerId === 'string' &&
    groups.length === 1 &&
    destinations.size === 1 &&
    !unresolved.size
      ? owner(from, selectedLayerId)
      : undefined
  const results = await Promise.all(
    [...destinations].map(([peer, parts]) =>
      request<Resolved>(peer, 'capture.resolve', {
        intent,
        groups: [...parts].map(([group, ids]) => ({ name: group.name, ids })),
        ...(peer === selected && { selectedLayerId }),
        ...(referenceId && { referenceId }),
      }),
    ),
  )
  const picks = results.flatMap((result) => result.picks)
  if (picks.length > targetLimit) throw Error('TOO_MANY_TARGETS')
  const accepted = new Set(picks.flatMap((pick) => pick.ids))
  const issues = results.flatMap((result) => result.issues ?? [])
  const incomplete = new Set<string>()
  for (const group of groups) {
    if (group.ids.every((id) => accepted.has(id))) continue
    unresolved.add(group.name)
    if (!issues.some((issue) => issue.name === group.name))
      issues.push({ name: group.name, code: 'stale' })
    for (const id of group.ids) incomplete.add(id)
  }
  return {
    picks: picks
      .filter((pick) => !pick.ids.some((id) => incomplete.has(id)))
      .sort((a, b) => order.get(a.ids[0])! - order.get(b.ids[0])!),
    unresolved: [...unresolved],
    ...(issues.length && { issues }),
  }
}

async function preview(from: Peer, fingerprints: FingerprintV1[], request: Request) {
  // 每个文档收到一条完整预览命令。回传证据恢复为原始草稿顺序。
  const batches = new Map<Peer, number[]>()
  fingerprints.forEach((fp, i) => {
    const peer = findFrame(from, fp.scope)
    if (!peer) throw Error('ROOT_UNAVAILABLE')
    const indices = batches.get(peer) ?? []
    indices.push(i)
    batches.set(peer, indices)
  })
  const results: unknown[] = []
  await Promise.all(
    inTab(from).map(async (peer) => {
      const indices = batches.get(peer)
      if (!indices) {
        peer.port.postMessage({
          ...address(peer),
          kind: 'command',
          method: 'matcher.clear',
          requestId: '',
        })
        return
      }
      const batch = await request<{ results: unknown[] }>(peer, 'matcher.previewGroup', {
        fingerprints: indices.map((i) => fingerprints[i]),
      })
      if (batch.results.length !== indices.length) throw Error('INCOMPLETE_PREVIEW')
      indices.forEach((i, offset) => {
        results[i] = batch.results[offset]
      })
    }),
  )
  return { results }
}

export const batchMethods = new Set([
  'capture.discover',
  'capture.resolve',
  'capture.layer',
  'capture.attested',
  'capture.hint',
  'matcher.previewGroup',
])

export async function dispatchBatch(from: Peer, command: Command, request: Request) {
  if (from.frame) throw Error('TOP_FRAME_REQUIRED')
  const { payload = {}, method } = command
  switch (method) {
    case 'capture.discover':
      return discover(
        from,
        request,
        payload.intent,
        payload.explore,
        payload.id,
        payload.referenceId,
      )
    case 'capture.resolve':
      return resolve(
        from,
        payload.groups ?? [],
        payload.intent ?? '',
        request,
        payload.selectedLayerId,
        payload.referenceId,
      )
    case 'capture.hint':
    case 'capture.layer': {
      const peer = owner(from, payload.id ?? '')
      if (!peer) throw Error('STALE_ELEMENT')
      return request(peer, method, payload)
    }
    case 'capture.attested': {
      const peer = owner(from, payload.id ?? '')
      if (!peer) throw Error('STALE_ELEMENT')
      const captured = await request<CaptureAttestation>(peer, method, payload)
      if (!scopeOf(peer)) throw Error('DOCUMENT_GONE')
      if (peer.frame) {
        captured.snapshot.url = from.url.href
        for (let frame = peer; frame.parent && frame.via; frame = frame.parent) {
          const { x, y } = frame.via
          for (const rect of [
            captured.snapshot.rect,
            captured.selection.rect,
            ...(captured.alternatives ?? []).map(({ rect }) => rect),
          ]) {
            if (!rect) continue
            rect.x += Math.round(x)
            rect.y += Math.round(y)
          }
        }
      }
      return captured
    }
    case 'matcher.previewGroup':
      return preview(from, payload.fingerprints ?? [], request)
    default:
      throw Error('UNKNOWN_METHOD')
  }
}
