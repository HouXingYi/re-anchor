import {
  accessibleName,
  compile,
  isExcludedPopupSurface,
  locatePopup,
  popupBounds,
  roleOf,
  visible,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import type { CaptureAttestation, IndexedElement } from '../../contracts/policy'
import { actionKeys, localRoot, simpleClass } from './anchors'
import { isSensitive } from './controls'
import { requiresLogin } from './auth'
import { describe, snapshot } from './evidence'
import { findPopup, popupBlocked, popupFingerprint, popupLabel, type PopupSelection } from './popup'
import { documentPrefix, type Scope } from './wire'

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return (
      '{' +
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item))
        .join(',') +
      '}'
    )
  }
  return JSON.stringify(value)
}

const locator = (fingerprint: FingerprintV1) => canonical({ ...fingerprint, intent: '' })
type Layers = { layers: { id: string; name: string }[]; layerId?: string }

// 仅在当前文档内比较，不把链接参数或原始控件内容写入快照、指纹或 IPC。
export function popupEvidenceIdentity(
  element: Element,
  kind: 'trigger' | 'panel' | 'target' = 'target',
) {
  // 消息等入口会更新数字角标。仍需同一入口节点、动作和文字；面板内控件保持精确比对。
  const label = (value: string | null) =>
    kind === 'trigger'
      ? value
          ?.normalize('NFKC')
          .trim()
          .replace(/(\p{Letter})\s*\(?\s*\d+\+?\s*\)?$/u, '$1')
      : value
  return JSON.stringify([
    element.localName,
    element.id,
    roleOf(element),
    label(element.getAttribute('aria-label')),
    element.getAttribute('aria-labelledby'),
    ...actionKeys.map((attr) => element.getAttribute(attr)),
    ...(kind === 'panel'
      ? [element.id ? undefined : simpleClass(element)]
      : [
          label(accessibleName(element)),
          element.getAttribute('href'),
          label(element.getAttribute('title')),
        ]),
  ])
}

export function popupEvidence(
  epoch: string,
  adapter: LocalRootAdapter,
  blocked: (el: Element) => boolean,
) {
  const records = new Map<
    string,
    {
      local: FingerprintV1
      key: string
      url: string
      trigger: WeakRef<Element>
      container?: WeakRef<Element>
      panelId: string
      triggerKey: string
      panelKey: string
      targetKey?: string
      attestation: CaptureAttestation
      peers: string[]
    }
  >()

  function create(pair: PopupSelection, target: Element, scope: Scope, layers: Layers) {
    if (popupBlocked(target, blocked)) throw Error('OBSCURED_TARGET')
    const bounds = popupBounds(target)
    if (!bounds || !pair.panel.contains(target) || isSensitive(target))
      throw Error('POPUP_UNVERIFIED')
    const local = popupFingerprint(pair, target)
    if (requiresLogin(local.scope)) throw Error('AUTH_EXPIRED')
    const result = adapter.query(compile(local), 'verify')
    if (
      result.decision !== 'matched' ||
      result.source !== 'direct' ||
      result.targets.length !== 1 ||
      adapter.resolve(result.targets[0]) !== target
    )
      throw Error('POPUP_UNVERIFIED')
    const frozen = snapshot(adapter, local, target)
    if (frozen.expected?.length !== 1) throw Error('POPUP_UNVERIFIED')
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('')
    const evidenceId = documentPrefix(epoch) + 'p' + nonce
    const { container } = locatePopup(localRoot(local.scope), local.target.popup!, pair.panelCss)
    const fingerprint = {
      ...local,
      scope: { ...scope, roots: [...scope.roots, ...local.scope.roots] },
    }
    const candidate = { name: fingerprint.intent, count: 1, fingerprint }
    const pick = {
      ...layers,
      name: fingerprint.intent,
      intent: fingerprint.intent,
      evidenceId,
      fingerprint,
      candidates: [candidate],
      summary: '已在展开时核验，悬浮面板收起后仍可确认。',
    }
    const { left, top, width, height } = bounds
    frozen.rect = { x: left, y: top, width, height }
    const selection: IndexedElement = {
      id: evidenceId,
      name: pick.name,
      role: roleOf(target).slice(0, 32),
      region: popupLabel(pair).slice(0, 100),
      context: target === pair.panel ? '展开时已核验的完整面板' : '展开时已核验的面板内控件',
      rect: {
        x: Math.round(left),
        y: Math.round(top),
        width: Math.round(width),
        height: Math.round(height),
      },
      ...(target === pair.panel && { kind: 'region' as const }),
    }
    records.set(evidenceId, {
      local,
      key: locator(fingerprint),
      url: location.href,
      trigger: new WeakRef(pair.trigger),
      ...(container && { container: new WeakRef(container) }),
      panelId: pair.panel.id,
      triggerKey: popupEvidenceIdentity(pair.trigger, 'trigger'),
      panelKey: popupEvidenceIdentity(pair.panel, 'panel'),
      ...(target !== pair.panel && { targetKey: popupEvidenceIdentity(target) }),
      attestation: {
        pick,
        snapshot: frozen,
        report: describe(result, adapter, local).report,
        visible: true,
        selection,
      },
      peers: [],
    })
    if (records.size > 64) records.delete(records.keys().next().value!)
    return pick
  }

  function inspect(id: string, fingerprint?: FingerprintV1) {
    const record = records.get(id)
    if (
      !record ||
      record.url !== location.href ||
      (fingerprint && record.key !== locator(fingerprint))
    )
      throw Error('STALE_ELEMENT')
    if (requiresLogin(record.local.scope)) throw Error('AUTH_EXPIRED')
    const root = localRoot(record.local.scope)
    const popup = record.local.target.popup!
    const live = locatePopup(root, popup, record.local.region!.css)
    const rootElement = root instanceof ShadowRoot ? root.host : root.documentElement
    if (
      !live.trigger ||
      live.trigger !== record.trigger.deref() ||
      (popup.relation === 'container' && live.container !== record.container?.deref()) ||
      blocked(rootElement) ||
      (live.container && blocked(live.container)) ||
      (live.panel && blocked(live.panel)) ||
      isSensitive(live.trigger) ||
      isExcludedPopupSurface(live.trigger) ||
      popupEvidenceIdentity(live.trigger, 'trigger') !== record.triggerKey ||
      (live.reason && live.reason !== 'POPUP_CLOSED')
    )
      throw Error('STALE_ELEMENT')
    if (
      popup.relation === 'idref' &&
      !['aria-controls', 'aria-owns', 'popovertarget'].some((attr) =>
        live.trigger!.getAttribute(attr)?.trim().split(/\s+/).includes(record.panelId),
      )
    )
      throw Error('STALE_ELEMENT')
    const panel = live.panel
    if (!panel && popup.relation === 'idref' && root.getElementById(record.panelId))
      throw Error('STALE_ELEMENT')
    const shown = !!panel && visible(panel) && !!popupBounds(panel)
    if (shown) {
      // 网站可在每次展开时重建面板。重新核验原触发点、关系和精确目标，
      // 不能仅凭数量相同接受复用 CSS 的其他控件。
      const pair = findPopup(panel, blocked, [live.trigger])
      if (
        !pair ||
        pair.panel !== panel ||
        pair.trigger !== live.trigger ||
        pair.popup.relation !== popup.relation ||
        popupEvidenceIdentity(panel, 'panel') !== record.panelKey
      )
        throw Error('STALE_ELEMENT')
      const result = adapter.query(compile(record.local), 'verify')
      const target =
        result.decision === 'matched' && result.source === 'direct' && result.targets.length === 1
          ? adapter.resolve(result.targets[0])
          : undefined
      if (
        !target ||
        !panel.contains(target) ||
        popupBlocked(target, blocked) ||
        isSensitive(target) ||
        (record.targetKey === undefined
          ? target !== panel
          : target === panel || popupEvidenceIdentity(target) !== record.targetKey)
      )
        throw Error('STALE_ELEMENT')
      // Web 会比对当前预览的节点令牌。重建后沿用冻结快照，报告更新到刚复验的节点。
      record.attestation.report = describe(result, adapter, record.local).report
    }
    return { record, shown }
  }

  function read(id: string, fingerprint?: FingerprintV1): CaptureAttestation {
    const { record, shown } = inspect(id, fingerprint)
    const alternatives = record.peers.flatMap((peer) => {
      try {
        return [inspect(peer).record.attestation.selection]
      } catch {
        return []
      }
    })
    return { ...record.attestation, visible: shown, ...(alternatives.length && { alternatives }) }
  }

  function associate(left: string, right: string) {
    records.get(left)?.peers.push(right)
    records.get(right)?.peers.push(left)
  }

  return { create, read, associate, has: (id: string) => records.has(id) }
}
