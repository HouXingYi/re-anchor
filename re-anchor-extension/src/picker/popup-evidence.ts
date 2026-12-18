/**
 * @file 悬浮面板展开时核验与离线取证缓存管理器。
 *
 * 上下游位置：
 * - 上游：由 `picker/picker.ts` 持有；在用户点选或按 F8 选中已展开的悬浮面板（或其中控件）时调用 `create`，
 *   在用户移开鼠标导致面板自动收起后，供 `capture.attested`、`capture.layer` 与 `capture.resolve` 调用 `read` 复验。
 * - 下游：依赖 `picker/popup.ts`、`content/evidence.ts`、`content/auth.ts` 与 `@re-anchor/matcher`，
 *   确保“展开时冻结快照、收起后仍可确认、重开时严格复验同一触发器与目标、变更即失效”。
 */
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
import type { CaptureAttestation, IndexedElement } from '../../../contracts/policy'
import { actionKeys, localRoot, simpleClass } from '../locator/anchors'
import { isSensitive } from '../discovery/controls'
import { requiresLogin } from '../content/auth'
import { describe, snapshot } from '../content/evidence'
import { findPopup, popupBlocked, popupFingerprint, popupLabel, type PopupSelection } from './popup'
import { documentPrefix, type Scope } from '../protocol/wire'

/**
 * 将任意 JSON 兼容值按排序后的属性键序列化为规范字符串，用于在忽略字段顺序的前提下精确比对指纹定位载荷。
 *
 * @param value 待规范化的对象、数组或原始值
 * @returns 确定性 JSON 字符串
 */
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

/** 剥离纯展示字段 `intent` 后计算指纹的规范定位键，用于核对宿主传回的指纹是否与原取证一致。 */
const locator = (fingerprint: FingerprintV1) => canonical({ ...fingerprint, intent: '' })

/** 点选层级链描述结构。 */
type Layers = { layers: { id: string; name: string }[]; layerId?: string }

/**
 * 为触发器、面板外壳或面板内目标生成文档本地身份签名，用于检测面板重建后的篡改或复用错配。
 * 仅在当前文档内存中比对，绝不把原始 `href` 参数或未脱敏文案写入快照、指纹或 IPC 消息。
 *
 * @param element 待签名的 DOM 元素
 * @param kind 角色分类：`trigger`（允许尾部未读角标数字如 `16`/`99+` 变动）、`panel`（核对壳结构）、`target`（精确核对）
 * @returns 本地身份签名 JSON 字符串
 */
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

/**
 * 创建当前文档的悬浮面板取证存储器（LRU 上限 64 条）。
 *
 * @param epoch 当前文档纪元，用于为 `evidenceId` 生成文档归属前缀
 * @param adapter 本地 DOM 匹配适配器
 * @param blocked 长期屏蔽状态判断谓词（故意传入 `policyBlocked` 而非含临时预览的 `blocked`，避免预览框污染核验）
 * @returns 提供 `create`、`read`、`associate`、`has` 方法的取证管理器
 */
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
      /** 与当前记录互为备选层级的同伴证据 ID（例如面板内按钮与完整面板外壳互相关联）。 */
      peers: string[]
    }
  >()

  /**
   * 在悬浮面板展开的瞬间执行完整核验、冻结离线静态快照并签发不可猜测的 `evidenceId`：
   * 1. 校验目标未被屏蔽、非敏感、位于面板内且页面未触发登录门禁；
   * 2. 用 `@re-anchor/matcher` 实测该本地指纹直接且唯一命中 `target`；
   * 3. 冻结静态快照并确认 `expected` 恰好含 1 个目标节点；
   * 4. 用 `WeakRef` 记住触发器与局部容器真实引用，并记录身份签名以备收起/重开复验。
   *
   * @param pair 已验证的浮层绑定信息
   * @param target 选中的面板外壳或内部控件
   * @param scope 当前文档绑定的完整顶层作用域
   * @param layers 本次点选产生的层级链
   * @returns 包含 `evidenceId`、`fingerprint`、`candidates` 和 `layers` 的点选结果
   */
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
      panelId: pair.controlledId ?? pair.panel.id,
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
    // 最多保留 64 条历史取证记录，超限时淘汰最旧项
    if (records.size > 64) records.delete(records.keys().next().value!)
    return pick
  }

  /**
   * 复验一条已存储的悬浮面板取证记录当前是否仍然有效：
   * - 校对页面完整 URL、指纹定位键、登录门禁；
   * - 校验原触发器（及 `container` 模式下的局部容器）仍是同一个存活 DOM 节点、未被敏感化/屏蔽且名称主体未变；
   * - 若为 `idref` 关系，校验触发器仍指向原 `panelId`；
   * - 若面板当前处于展开可见态，额外重新执行 `findPopup` 与 `adapter.query` 唯一复验，
   *   并刷新 `attestation.report` 的节点令牌，同时保留展开时冻结的 `snapshot`。
   *
   * @param id 证据编号（`evidenceId`）
   * @param fingerprint 可选的期望指纹，传入时强制核对与原取证一致
   * @returns 通过复验的内部记录与面板当前可见状态 `shown`
   */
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

  /**
   * 读取并复验指定证据，同时顺带筛选仍有效的同伴备选层级（如对应完整面板）一并返回。
   *
   * @param id 证据编号
   * @param fingerprint 可选的期望指纹校验参数
   * @returns 完整的 `CaptureAttestation` 对象（含最新 `visible` 状态与有效 `alternatives`）
   */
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

  /** 将两条关联证据（例如同一面板内的控件与面板整块）双向登记为备选层级。 */
  function associate(left: string, right: string) {
    records.get(left)?.peers.push(right)
    records.get(right)?.peers.push(left)
  }

  return { create, read, associate, has: (id: string) => records.has(id) }
}
