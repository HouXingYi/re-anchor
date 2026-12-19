/**
 * @file 长期屏蔽策略与临时试用屏蔽的运行时仲裁器。
 *
 * 上下游位置：
 * - 上游：由 `content/content.ts` 创建并挂载；接收 `policy.apply`（长期策略）、`matcher.block`（试用屏蔽）
 *   以及父文档下发的 `cover`（整帧遮挡）状态。
 * - 下游：通过 `@re-anchor/matcher` 持续订阅每条规则的 DOM 匹配变更，驱动 `content/overlay.ts` 绘制遮罩/模糊，
 *   调用 `content/evidence.ts` 上报试用屏蔽变更，在全局捕获阶段仲裁交互拦截，并向后台同步实际生效的长期规则 ID。
 */
import {
  compile,
  layoutSize,
  type LocalRootAdapter,
  type Plan,
  type RuleBundle,
} from '@re-anchor/matcher'
import type { Mask } from '../../../contracts/policy'
import type { Guard } from '../protocol/wire'
import { describe } from './evidence'
import type { overlay } from './overlay'

/**
 * 同一节点命中多条规则时的视觉强度优先级：遮罩（overlay=2）> 模糊（blur=1）> 透明（transparent=0）。
 * 数值越大越严格，确保强屏蔽效果不会被弱效果覆盖。
 */
const priority: Record<Mask, number> = { transparent: 0, blur: 1, overlay: 2 }

/** 临时试用屏蔽（`matcher.block`）在活跃订阅表中使用的保留内部 ID，不计入长期 `policy.status`。 */
const previewId = ':preview'

/** 单条已编译并处于实时监听中的守卫状态。 */
type Active = {
  guard: Guard
  matched: boolean
  plan: Plan
  nodes: Element[]
  stop: () => void
}

/**
 * 获取元素在渲染组合树中的逻辑父节点（依次沿 `assignedSlot`、普通 `parentElement`、Shadow 宿主向上追溯），
 * 以便跨 Slot 与 Shadow 边界准确判断祖先是否已被屏蔽。
 *
 * @param el 目标元素
 * @returns 上级逻辑父元素；到达顶层文档根时返回 `null`
 */
function parentOf(el: Element): Element | null {
  return el.assignedSlot ?? el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? null
}

/**
 * 判断目标元素的任意祖先是否已出现在当前生效屏蔽集合中。
 *
 * @param el 目标元素
 * @param masks 当前生效的元素到遮蔽模式映射表
 * @returns 是否存在已生效的父级屏蔽
 */
function maskedParent(el: Element, masks: Map<Element, Mask>) {
  for (let parent = parentOf(el); parent; parent = parentOf(parent))
    if (masks.has(parent)) return true
  return false
}

/**
 * 合并全部活跃规则的命中节点，执行两阶段屏蔽仲裁：
 * 1. 同节点仲裁：同一元素被多条规则命中时，按 `overlay > blur > transparent` 取最强屏蔽模式；
 * 2. 父子仲裁：若某元素的祖先已生效屏蔽，则从最终渲染表中剔除该后代节点，防止父子叠画双重遮罩；
 *    同时底层仍保留子规则的 `adapter.observe` 订阅，一旦父级规则停用或失配，子策略立刻无缝接管。
 *
 * @param states 当前全部活跃守卫状态列表
 * @returns 经优先级与父子仲裁后的最终节点遮蔽表
 */
function coalesce(states: Active[]) {
  const masks = new Map<Element, Mask>()
  for (const { nodes, guard } of states)
    for (const node of nodes) {
      const old = masks.get(node)
      if (!old || priority[guard.mask] > priority[old]) masks.set(node, guard.mask)
    }
  for (const node of masks.keys()) if (maskedParent(node, masks)) masks.delete(node)
  return masks
}

/**
 * 创建当前文档的屏蔽守卫管理器。
 *
 * @param adapter 本地 DOM 匹配适配器
 * @param display 闭合 Shadow DOM 覆盖层实例
 * @param report 向后台上报事件（`policy.status`、`policy.error`、`matcher.changed`）的回调
 * @param refreshFrames 屏蔽集合更新后触发子 iframe 遮挡状态同步的回调
 * @returns 包含 `apply`、`preview`、`blocked`、`policyBlocked`、`intercept`、`frameCover` 的守卫控制器
 */
export function policyGuards(
  adapter: LocalRootAdapter,
  display: ReturnType<typeof overlay>,
  report: (type: string, payload: unknown) => void,
  refreshFrames: () => void,
) {
  const active = new Map<string, Active>()
  /** 全部生效屏蔽（含长期策略 + 临时试用屏蔽），用于渲染覆盖层与交互拦截。 */
  let masks = new Map<Element, Mask>()
  /** 仅包含长期策略的生效屏蔽（排除 `:preview`），用于在悬浮面板证据复验时避免临时预览污染校验。 */
  let policyMasks = masks
  /** 父文档是否已屏蔽当前整个子 iframe；为真时子文档内不再重复绘制遮罩但全面阻断交互。 */
  let coveredByFrame = false
  let lastStatus: string | undefined
  let queued = false

  /** 判断某节点是否被任意屏蔽（整帧覆盖、长期策略或临时试用屏蔽）覆盖。 */
  function blocked(node: Element) {
    return coveredByFrame || masks.has(node) || (masks.size > 0 && maskedParent(node, masks))
  }

  /** 判断某节点是否被长期策略屏蔽（忽略临时试用屏蔽）。 */
  function policyBlocked(node: Element) {
    return (
      coveredByFrame ||
      policyMasks.has(node) ||
      (policyMasks.size > 0 && maskedParent(node, policyMasks))
    )
  }

  /**
   * 在微任务中重新仲裁当前所有守卫规则：
   * - 重算 `masks` 与 `policyMasks`；
   * - 收集可以整块合并绘制的连续卡片组（`layoutGroup`）与需按可视口裁剪的悬浮面板（`popup`）；
   * - 同步覆盖层、刷新子 iframe 遮挡状态，并仅在实际生效长期策略 ID 列表变化时上报 `policy.status`。
   */
  function update() {
    queued = false
    const states = [...active.values()]
    masks = coveredByFrame ? new Map() : coalesce(states)
    policyMasks =
      !coveredByFrame && active.has(previewId)
        ? coalesce(states.filter(({ guard }) => guard.id !== previewId))
        : masks
    const ids: string[] = []
    const groups: Element[][] = []
    const popups = new Set<Element>()
    for (const state of states) {
      // 合并的只有画面。父级覆盖或更强的屏蔽方式抢占任一成员时，仍逐个绘制。
      const group =
        state.plan.bundle.schemaVersion === 1 ? state.plan.bundle.target.layoutGroup : undefined
      if (
        group &&
        state.matched &&
        state.nodes.length === layoutSize(group) &&
        state.nodes.every((node) => masks.get(node) === state.guard.mask)
      )
        groups.push(state.nodes)
      if (state.plan.bundle.schemaVersion === 1 && state.plan.bundle.target.popup)
        for (const node of state.nodes) popups.add(node)
      if (state.guard.id === previewId) continue
      if (state.nodes.some((n) => masks.has(n))) ids.push(state.guard.id)
    }
    display.watch(masks, groups, popups)
    refreshFrames()
    const status = JSON.stringify(ids)
    if (lastStatus !== status) {
      report('policy.status', { ids })
      lastStatus = status
    }
  }

  /** 将状态重算合并到当前微任务周期，避免单次批量增删规则触发多次重绘与状态上报。 */
  function schedule() {
    if (!queued) {
      queued = true
      queueMicrotask(update)
    }
  }

  /** 编译单条守卫规则并启动实时 DOM 观察；即使首次未命中也会持续监听延迟加载或浮层展开。 */
  function add(guard: Guard) {
    const plan = compile(guard.fingerprint)
    const state: Active = { guard, matched: false, nodes: [], plan, stop: () => {} }
    state.stop = adapter.observe(plan, (delta) => {
      state.matched = delta.current.decision === 'matched'
      state.nodes = delta.current.targets
        .map((ref) => adapter.resolve(ref))
        .filter((el): el is Element => !!el)
      if (guard.id === previewId) {
        const { report: result } = describe(delta.current, adapter, plan.bundle)
        report('matcher.changed', {
          ...result,
          added: delta.added.length,
          removed: delta.removed.length,
        })
      }
      schedule()
    })
    active.set(guard.id, state)
  }

  /** 停止并移除指定 ID 的规则监听。 */
  function remove(id: string) {
    active.get(id)?.stop()
    active.delete(id)
  }

  /**
   * 增量同步宿主下发的长期屏蔽策略列表：
   * - 保留版本号、遮蔽模式及指纹完全未变的已有订阅，避免重复编译和遮罩闪烁；
   * - 撤销已删除、已停用或已变更的旧规则，再订阅新增/更新规则；
   * - 每次同步强制重置 `lastStatus`，确保宿主一定能收到最新生效回执。
   *
   * @param guards 宿主下发的长期规则列表
   */
  function apply(guards: Guard[]) {
    const byId = new Map(guards.filter((g) => g.enabled !== false).map((g) => [g.id, g]))
    for (const [id, { guard }] of active) {
      if (id === previewId) continue
      const next = byId.get(id)
      if (
        next &&
        next.revision === guard.revision &&
        next.mask === guard.mask &&
        JSON.stringify(next.fingerprint) === JSON.stringify(guard.fingerprint)
      ) {
        byId.delete(id)
      } else remove(id)
    }
    // 每次宿主同步策略后报告当前结果。后续 DOM 变化只报告实际生效集合的变化。
    lastStatus = undefined
    for (const guard of byId.values()) {
      try {
        add(guard)
      } catch {
        report('policy.error', { id: guard.id, reason: 'INVALID_RULE' })
      }
    }
    schedule()
  }

  /**
   * 开启或关闭临时试用屏蔽（不影响长期策略）。
   *
   * @param fingerprint 待试用的指纹；传 `undefined` 表示关闭试用屏蔽
   * @param mode 试用遮蔽模式，默认 `overlay`
   * @returns 当前试用屏蔽是否处于开启状态
   */
  function preview(fingerprint?: RuleBundle, mode: Mask = 'overlay') {
    remove(previewId)
    schedule()
    if (fingerprint)
      add({
        id: previewId,
        revision: 0,
        enabled: true,
        mask: mode,
        fingerprint,
      })
    return { enabled: !!fingerprint }
  }

  /** 更新当前文档是否被父文档整帧遮挡的状态。 */
  function frameCover(next: boolean) {
    if (coveredByFrame === next) return
    coveredByFrame = next
    schedule()
  }

  /**
   * 捕获阶段交互仲裁：判断当前事件传播路径是否触及任一被屏蔽元素。
   * 除了检查已缓存的 `masks`，针对非用户合成事件（`!event.isTrusted`）触发的 `click`/`submit`/`beforeinput`，
   * 额外同步执行 `adapter.checkTarget` 即时校验，防止页面脚本在同一 JS 任务内刚插入节点就立刻 `.click()`
   * 绕过尚未投递的 `MutationObserver`。
   *
   * @param event 浏览器原生或脚本派发的事件对象
   * @param path `event.composedPath()` 返回的完整事件传播路径
   * @returns 是否应立即拦截并阻断该事件
   */
  function intercept(event: Event, path: EventTarget[]) {
    if (coveredByFrame) return true
    if (!active.size) return false
    if (path.some((node) => masks.has(node as Element))) return true
    // 同一 JS 任务内同步插入及触发 click 时，观察器还来不及投递新增节点。
    if (!event.isTrusted && ['click', 'submit', 'beforeinput'].includes(event.type)) {
      for (const { plan } of active.values()) {
        if (adapter.checkTarget(plan, path) === 'match') return true
      }
    }
    return false
  }
  return { apply, preview, blocked, policyBlocked, intercept, frameCover }
}
