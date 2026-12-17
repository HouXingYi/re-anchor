/**
 * @fileoverview 业务区域（Region）与行单元（Units）范围解析器。
 *
 * 本文件职责：
 * - `resolveRegion`：根据 `region.css` 与可选的同构标题消歧规则（`region.heading`），唯一定位业务区域。
 * - `resolveArea`：串联区域定位、区域可见性、文档加载态（`documentReady`）、就绪标记（`readyCss`）
 *   以及 `aria-busy="true"` 忙碌态守卫，确认当前页面已就绪可查询。
 * - `resolveUnits`：按 `units.css` 枚举期望覆盖的行集合，检验 `aria-rowcount` 完整性与 `unitKey`
 *   全表唯一性，并依次应用 `take`、`position`、`condition`、`identity` 与点击行过滤；在空结果时精确
 *   区分事件越界、条件无满足项、指定对象丢失、有证据合法空集与覆盖未证明五种状态。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `src/core/resolve.ts` 在候选搜索前调用；其中 `resolveRegion` 也经 `src/index.ts` 对外导出。
 * - 下游：依赖 `src/dom/dom.ts`（归一化/渲染/可见性/特征断言）与 `src/dom/selection.ts`（行条件判断）。
 */

import { normalized, rendered, satisfies, visible } from './dom.js'
import { conditionMatches } from './selection.js'
import type { Decision, DomRoot, FingerprintV1, NodeRef, VerificationEvidence } from '../types.js'

/** 匹配边界节点类型：具体区域/行元素，或无区域约束时的整个文档根 */
export type Boundary = Element | DomRoot

/** 已解析的待核验行映射表：键为行边界元素（无 `units` 时为区域本身），值为唯一业务键（无 `units` 时为空串） */
export type UnitMap = Map<Boundary, string>

/** 范围解析阶段的提前中止决策结构 */
type Halt = { decision: Decision; reasonCode?: string }

/**
 * 唯一定位指纹声明的业务区域容器。
 *
 * 查询、事件拦截与静态现场复用同一规则：
 * - 无 `heading` 时要求 `region.css` 命中数严格为 1；
 * - 配置 `heading` 时，仅在每个已渲染候选模块的指定局部位置（`heading.css`）比对可见标题，
 *   不依赖模块顺序，也不允许用卡片正文中的同名文字补足证据；若同一候选模块内可见标题数不为 1，
 *   或存在多个匹配模块，均直接判定为 `AMBIGUOUS_REGION`。
 *
 * @param root 当前生效的文档根
 * @param region 指纹中的区域定义
 * @returns 唯一命中的 `{ area }`，或 `REGION_PENDING` / `AMBIGUOUS_REGION` 中止态
 */
export function resolveRegion(
  root: DomRoot,
  region: NonNullable<FingerprintV1['region']>,
): { area: Element } | Halt {
  const matches = root.querySelectorAll(region.css)
  const { heading } = region
  const missing: Halt = { decision: 'waiting', reasonCode: 'REGION_PENDING' }
  const ambiguous: Halt = { decision: 'uncertain', reasonCode: 'AMBIGUOUS_REGION' }
  if (!matches.length) return missing
  if (!heading) return matches.length === 1 ? { area: matches[0] } : ambiguous
  const expected = normalized(heading.equals)
  let area: Element | undefined
  for (const candidate of matches) {
    if (!rendered(candidate)) continue
    // 仅统计当前模块指定路径下处于可见状态的标题节点，排除隐藏占位标题
    const titles = [...candidate.querySelectorAll(heading.css)].filter(visible)
    if (!titles.some((title) => normalized(title.textContent || '') === expected)) continue
    // 命中两个以上模块，或当前模块自身在指定路径下存在多个可见标题，均属歧义
    if (area || titles.length !== 1) return ambiguous
    area = candidate
  }
  return area ? { area } : missing
}

/**
 * 解析当前评估的有效查找区域并检查页面就绪状态。
 *
 * @param root 当前生效的文档根
 * @param fingerprint 编译计划中的指纹配置
 * @param live 是否处于实时模式（`true` 时允许先于 `DOMContentLoaded` 生效以便首击防护）
 * @param qualifiedPopup 若为悬浮规则，传入已前置通过定位与安全校验的面板元素作为区域
 * @returns 就绪的查找边界 `{ area }`，或等待/不确定中止态
 */
export function resolveArea(
  root: DomRoot,
  { region, verify }: FingerprintV1,
  live = false,
  qualifiedPopup?: Element,
): { area: Boundary } | Halt {
  let area: Boundary = root
  if (region) {
    // 悬浮面板已由 `locatePopup` 绑定关系定位，直接作为区域使用，跳过泛化 `resolveRegion`
    const selected = qualifiedPopup ? { area: qualifiedPopup } : resolveRegion(root, region)
    if ('decision' in selected) return selected
    area = selected.area
    // 区域容器只要参与布局（含高度为 0 的空列表容器）即视为已渲染；被隐藏则继续等待
    if (verify.ready === 'regionVisible' && !rendered(area)) {
      return { decision: 'waiting', reasonCode: 'REGION_HIDDEN' }
    }
  }

  const doc = root.ownerDocument ?? (root as Document)
  // 实时防护可先于 DOMContentLoaded 生效，确认预览（verify）仍需等待完整文档加载完成。
  const loading = !live && verify.ready === 'documentReady' && doc.readyState === 'loading'
  const missingMarker = verify.readyCss && !root.querySelector(verify.readyCss)
  // 区域自身祖先或内部仍标有 `aria-busy="true"` 时表示异步渲染/拉取未完成，保持等待
  const busy =
    (area.nodeType === 1 && (area as Element).closest('[aria-busy="true"]')) ||
    area.querySelector('[aria-busy="true"]')
  if (loading || missingMarker || busy) return { decision: 'waiting', reasonCode: 'NOT_READY' }
  return { area }
}

/**
 * 枚举当前业务区域内应当参与匹配的期望行单元集合，并评估列表覆盖完整性。
 *
 * 核心设计原则：必须先独立确定应覆盖的行集合，再逐行查找目标按钮；
 * 若用按钮反推行数，按钮意外消失时会把漏选误判为合法空集。
 *
 * @param area 已确认就绪的查找区域
 * @param fingerprint 编译计划中的指纹配置
 * @param evidence 核验证据对象（写入实际纳入的 `unitCount`）
 * @param reference 节点引用签发器（当未配置 `units.unitKey` 时以行令牌作兜底键）
 * @param eventTarget 可选：事件同步复核时的事件源元素，用于收敛到被点击的那一行
 * @returns 待核验行集合 `{ rows, complete }`，或空态/缺失/不确定中止态
 */
export function resolveUnits(
  area: Boundary,
  { units, identity, verify, position, mode, condition, target }: FingerprintV1,
  evidence: VerificationEvidence,
  reference: (node: Element) => NodeRef,
  eventTarget?: Element,
): { rows: UnitMap; complete: boolean } | Halt {
  const rows: UnitMap = new Map()
  // 无行单元定义时，直接把整个区域作为唯一边界（`unitCount` 保持为 `null`）
  if (!units) {
    rows.set(area, '')
    return { rows, complete: true }
  }

  const keys = new Set<string>()
  const all = area.querySelectorAll(units.css)
  const eventRow = eventTarget?.closest(units.css)
  // 若列表容器声明了 `aria-rowcount`（虚拟列表常见属性），且总行数未知（<0）或大于当前 DOM 暴露行数，
  // 则无法证明覆盖了全部对象，标记 `complete = false`
  const expected = Number((area as Element).getAttribute?.('aria-rowcount'))
  const complete = !(expected < 0 || expected > all.length)

  let rowIndex = 0
  for (const row of all) {
    // 先跳过不满足行级硬前置条件（`units.must`）的占位行/表头行
    if (units.must?.some((condition) => !satisfies(row, condition, area))) continue
    const key = units.unitKey ? row.getAttribute(units.unitKey) : reference(row).token
    // 即使只检查一次点击（传入了 `eventTarget`），也必须扫描所有有效行以排除业务键缺失或重复的情况。
    if (!key?.trim() || keys.has(key))
      return { decision: 'uncertain', reasonCode: 'IDENTITY_UNPROVEN' }
    keys.add(key)
    rowIndex++
    // 按规则模式逐步过滤本轮需要实际核验的目标行
    if (target.take !== undefined && rowIndex > target.take) continue
    if (mode === 'position' && rowIndex !== position) continue
    if (mode === 'condition' && !conditionMatches(row, condition!)) continue
    if (identity && key !== identity.expected) continue
    if (eventTarget && row !== eventRow) continue
    rows.set(row, key)
  }
  evidence.unitCount = rows.size
  if (rows.size) return { rows, complete }

  // 以下处理 `rows.size === 0` 的各类空结果分支：
  // 1) 事件复核点击未落在任何目标行内 → 明确排除
  if (eventTarget) return { decision: 'mismatch', reasonCode: 'OUTSIDE_UNIT' }
  // 2) 条件模式但列表非空 → 说明有数据行但均不符合业务条件，返回明确空集
  if (mode === 'condition' && all.length > 0)
    return { decision: 'empty', reasonCode: 'NO_ELIGIBLE_ITEMS' }
  // 3) 列表覆盖完整时：指定对象规则若见其他行或空态提示，可确证目标对象已删除（OBJECT_MISSING）；
  //    全表规则若开启 `requireEvidence` 且见到可见空态提示，可确证列表合法为空（empty）
  if (complete) {
    const empty = verify.emptyCss && area.querySelector(verify.emptyCss)
    if (identity && (keys.size || empty))
      return { decision: 'mismatch', reasonCode: 'OBJECT_MISSING' }
    if (!identity && empty && visible(empty) && verify.empty === 'requireEvidence')
      return { decision: 'empty' }
  }
  // 4) 既无数据又缺乏可见空态证据（或虚拟列表未暴露完整行）→ 拒绝武断判空，保留不确定性
  return { decision: 'uncertain', reasonCode: 'COVERAGE_UNPROVEN' }
}
