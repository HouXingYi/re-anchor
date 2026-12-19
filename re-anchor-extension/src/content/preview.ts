/**
 * @file 规则预览会话与页面证据失效检测（`matcher.stale`）管理器。
 *
 * 上下游位置：
 * - 上游：由 `content/content.ts` 持有，响应 `matcher.preview`、`matcher.previewGroup` 与 `matcher.clear`。
 * - 下游：使用 `@re-anchor/matcher` 求值候选指纹，通过 `content/evidence.ts` 生成人类可读报告，
 *   调用 `content/overlay.ts` 绘制橙色预览框，并通过 `MutationObserver`、路由监听与悬浮面板订阅检测语义漂移。
 */
import {
  compile,
  layoutSize,
  locatePopup,
  type DomRoot,
  type LocalRootAdapter,
  type Plan,
  type RuleBundle,
} from '@re-anchor/matcher'
import { localRoot } from '../locator/anchors'
import { requiresLogin } from './auth'
import { describe } from './evidence'
import { publicDestination } from '../discovery/links'
import type { overlay } from './overlay'
import { popupEvidenceIdentity } from '../picker/popup-evidence'
import type { Payload } from '../protocol/wire'

/** 单条处于预览中的指纹及其当前语义快照签名。 */
type Preview = {
  plan: Plan
  /** 用于判断实质性命中结果是否发生漂移的确定性 JSON 签名。 */
  signature: string
  nodes: Element[]
  /** 是否满足整块连续卡片组绘制条件。 */
  group: boolean
}

/**
 * 创建当前文档的预览会话控制器。
 *
 * @param adapter 本地 DOM 匹配适配器
 * @param display 闭合覆盖层实例，用于绘制橙色预览外框
 * @param onStale 预览证据因页面实质变化或登录门禁失效时触发的回调，参数为递增后的 `contextRevision`
 * @returns 提供 `preview`、`previewGroup`、`clear` 与 `revision` 的会话控制器
 */
export function previewSession(
  adapter: LocalRootAdapter,
  display: ReturnType<typeof overlay>,
  onStale: (revision: number) => void,
) {
  let active: Preview[] = []
  let popupSubscriptions: (() => void)[] = []
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  /** 为触发器/面板/容器 DOM 引用分配稳定递增序号，用于捕捉节点替换（即使 CSS 选择器依然命中同结构新节点）。 */
  const identity = new WeakMap<Element, number>()
  let sequence = 0

  /**
   * 提取悬浮面板规则的本地身份签名，涵盖页面 URL、触发器/面板/容器的真实节点引用序号以及稳定特征，
   * 以识别面板收起、重建、替换触发器或改写内部链接等实质变化。
   *
   * @param plan 已编译的匹配计划
   * @param nodes 本轮实际命中的元素集合
   * @returns 用于纳入预览签名的身份数组（非浮层规则返回 `undefined`）
   */
  function popupIdentity(plan: Plan, nodes: Element[]) {
    if (plan.bundle.schemaVersion !== 1) return
    const { scope, target, region } = plan.bundle
    if (!target.popup || !region) return
    try {
      const { trigger, panel, container } = locatePopup(localRoot(scope), target.popup, region.css)
      const anchors = [trigger, panel, container].map((node) => {
        if (!node) return null
        if (!identity.has(node)) identity.set(node, ++sequence)
        return identity.get(node)
      })
      return [
        location.href,
        ...anchors,
        trigger && popupEvidenceIdentity(trigger, 'trigger'),
        ...nodes.map((node) => popupEvidenceIdentity(node, node === panel ? 'panel' : 'target')),
      ]
    } catch {
      return null
    }
  }

  /**
   * 对单条规则执行验证态查询并构建稳定签名。
   * 故意排除查询耗时、整页 DOM 变动计数和无关侧栏广告/播放计数更新，
   * 仅当决策、原因码、节点集合、冲突、行身份、公开链接路径或浮层身份发生变化时才触发 `matcher.stale`。
   *
   * @param plan 已编译的匹配计划
   * @returns 命中节点数组、可读报告对象与语义签名字符串
   */
  function evaluate(plan: Plan) {
    const result = adapter.query(plan, 'verify')
    const { nodes, report } = describe(result, adapter, plan.bundle)
    // 不比较耗时、整页变动次数和无关候选。节点替换、行身份变更、集合变化、
    // 新歧义和可见登录门禁仍会使证据失效。路径仅在内容脚本内比对。
    const signature = JSON.stringify([
      location.origin + location.pathname,
      result.decision,
      result.reasonCode,
      result.source,
      result.targets,
      result.conflicts,
      result.missingUnits,
      result.verification?.coveredUnits,
      report.items,
      nodes.map((el) => (el.matches('a[href]') ? publicDestination(el) : undefined)),
      popupIdentity(plan, nodes),
    ])
    return { nodes, report, signature }
  }

  /** 将当前所有活跃预览条目的命中节点统一提交给覆盖层重绘。 */
  function draw() {
    display.preview(
      active.flatMap(({ nodes }) => nodes),
      active.flatMap(({ group, nodes }) => (group ? [nodes] : [])),
      new Set(
        active.flatMap(({ plan, nodes }) =>
          plan.bundle.schemaVersion === 1 && plan.bundle.target.popup ? nodes : [],
        ),
      ),
    )
  }

  /** 过滤掉扩展自身覆盖层宿主（`display.host`）的挂载/卸载变更，避免引发自激循环。 */
  function affectsPage(record: MutationRecord) {
    if (record.target === display.host) return false
    if (record.type !== 'childList') return true
    return [...record.removedNodes, ...record.addedNodes].some((node) => node !== display.host)
  }

  /** 清空所有活跃预览并递增 `contextRevision` 通知宿主证据已过期。 */
  function stale() {
    clear()
    onStale(++revision)
  }

  /**
   * 固定防抖窗口到期后复核所有活跃预览：
   * - 若出现登录门禁或普通规则签名变化，立即整组失效并清框；
   * - 若是悬浮面板开合变化，保留底层订阅以持续唤醒工作台（先清掉当前面板外框并上报 `matcher.stale`，
   *   由工作台发起下一次核验请求后再决定是否重绘）。
   */
  function recheck() {
    timer = undefined
    let popupChanged = false
    for (const view of active) {
      const { plan, signature } = view
      if (requiresLogin(plan.bundle.scope)) {
        stale()
        return
      }
      const next = evaluate(plan)
      if (next.signature === signature) continue
      if (plan.bundle.schemaVersion !== 1 || !plan.bundle.target.popup) {
        stale()
        return
      }
      // 保留悬浮面板的监听订阅，使面板再次展开/收起时仍能唤醒工作台进行复验后再重绘。
      view.signature = next.signature
      view.nodes = []
      popupChanged = true
    }
    if (popupChanged) {
      draw()
      onStale(++revision)
    }
  }

  /**
   * 使用固定 80ms 节流窗口合并密集 DOM 变动，而非重置型防抖，
   * 确保页面侧栏广告或倒计时高频刷新时也不会把复核无限推迟。
   */
  function schedule() {
    if (active.length && timer === undefined) timer = setTimeout(recheck, 80)
  }

  const monitor = new MutationObserver((records) => {
    if (!records.some(affectsPage)) return
    display.update()
    schedule()
  })
  const watch = (root: DomRoot) =>
    monitor.observe(root, { subtree: true, childList: true, attributes: true, characterData: true })
  watch(document)
  addEventListener('popstate', schedule)
  addEventListener('resize', () => {
    if (
      active.some(
        ({ plan }) =>
          plan.bundle.schemaVersion === 1 &&
          (plan.bundle.target.layoutGroup || plan.bundle.target.popup),
      )
    )
      schedule()
  })
  // 若浏览器支持 Navigation API，同步监听 SPA 路由项切换
  if ('navigation' in window && window.navigation instanceof EventTarget) {
    window.navigation.addEventListener('currententrychange', schedule)
  }

  /** 清除全部活跃预览、悬浮面板订阅、定时器与覆盖层预览框，并重置仅监听顶层文档。 */
  function clear() {
    active = []
    for (const stop of popupSubscriptions) stop()
    popupSubscriptions = []
    clearTimeout(timer)
    timer = undefined
    display.preview([])
    monitor.disconnect()
    watch(document)
  }

  /**
   * 原子求值并展示一组预览指纹：
   * - 先对整组完成求值再一次性替换活跃态，避免多目标预览相互递增 `contextRevision` 或只保留最后一个高亮框；
   * - 若与上一轮活跃预览的签名相比已有变化（含刚发生节点替换但 `MutationObserver` 尚未投递的场景），同步递增 `revision`；
   * - 为悬浮面板规则挂载 `adapter.observe`、为 Open Shadow 规则追加局部根观察。
   *
   * @param fingerprints 本文档负责预览的指纹数组
   * @returns 与入参顺序对应的详细验证报告列表（均附带统一 `contextRevision`）
   */
  function previewGroup(fingerprints: RuleBundle[]) {
    const evaluations = fingerprints.map((fp) => {
      const plan = compile(fp)
      return { plan, ...evaluate(plan) }
    })
    // 整组先求值再一起替换，避免不同目标相互改变证据版本，或只显示最后一项。
    // 节点刚发生替换，尚未投递 MutationObserver 时也要同步发现。
    if (
      active.length &&
      (active.length !== evaluations.length ||
        active.some((prev, index) => prev.signature !== evaluations[index].signature))
    )
      revision++
    clear()
    for (const { plan, signature, nodes, report } of evaluations) {
      const layout = plan.bundle.schemaVersion === 1 ? plan.bundle.target.layoutGroup : undefined
      active.push({
        plan,
        signature,
        nodes,
        group: !!layout && report.decision === 'matched' && nodes.length === layoutSize(layout),
      })
      if (plan.bundle.schemaVersion === 1 && plan.bundle.target.popup) {
        let initialized = false
        popupSubscriptions.push(
          adapter.observe(plan, () => {
            if (initialized) {
              display.update()
              schedule()
            }
            initialized = true
          }),
        )
      }
      if (!plan.bundle.scope.roots.length) continue
      try {
        localRoot(plan.bundle.scope, watch)
      } catch {
        /* SDK 在预览结果中报告不可用根。 */
      }
    }
    draw()
    return { results: evaluations.map(({ report }) => ({ ...report, contextRevision: revision })) }
  }

  /** 单指纹预览便捷入口（内部复用 `previewGroup`）。 */
  function preview(payload: Payload) {
    return previewGroup([payload.fingerprint!]).results[0]
  }
  return { preview, previewGroup, clear, revision: () => revision }
}
