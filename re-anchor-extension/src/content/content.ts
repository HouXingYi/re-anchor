/**
 * @file 业务网页内容脚本主入口（注入所有顶层页面与跨源子 iframe，`run_at: document_start`）。
 *
 * 上下游位置：
 * - 上游：由 Chrome MV3 扩展按 `manifest.json` 注入到每个 HTTP/HTTPS 文档，经 `content/channel.ts` 接收
 *   `background/worker.ts` 转发的控制命令。
 * - 下游：组装本地 DOM 适配器（`@re-anchor/matcher`）、闭合覆盖层（`content/overlay.ts`）、
 *   长期/试用屏蔽守卫（`content/guards.ts`）、点选状态机（`picker/picker.ts`）、预览会话（`content/preview.ts`）、
 *   静态快照取证（`content/evidence.ts`）与登录门禁探测（`content/auth.ts`），并在全局捕获阶段统一仲裁用户交互事件。
 */
import { createDOMAdapter, sdkVersion } from '@re-anchor/matcher'
import { requiresLogin } from './auth'
import { documentChannel } from './channel'
import { snapshot } from './evidence'
import { previewSession } from './preview'
import { overlay } from './overlay'
import { picker } from '../picker/picker'
import { policyGuards } from './guards'
import { randomId, type Command } from '../protocol/wire'

/** 当前文档实例的唯一随机纪元，每次页面加载/重载重新生成，用于拒绝旧文档的迟到命令。 */
const documentEpoch = randomId()

/** 绑定当前文档的本地匹配适配器，负责查询与持续监听 Open Shadow 和常规 DOM。 */
const adapter = createDOMAdapter(document, { epoch: documentEpoch })

/** 独立的闭合 Shadow DOM 视觉层，承载屏蔽遮罩、毛玻璃、预览框与点选高亮框。 */
const display = overlay()

/** 建立与后台 Service Worker 的文档长连接，以及父子 iframe 拓扑和遮挡状态同步。 */
const { report, scope, refreshFrames, frameViews } = documentChannel(
  documentEpoch,
  run,
  revoke,
  (node) => guards.blocked(node),
  (covered) => guards.frameCover(covered),
)

/** 长期策略与试用屏蔽的运行时守卫。 */
const guards = policyGuards(adapter, display, report, refreshFrames)

/** 鼠标点选、悬浮面板取证、元素发现与批量解析状态机。 */
const selection = picker(
  documentEpoch,
  report,
  scope,
  display.hover,
  adapter,
  guards.blocked,
  guards.policyBlocked,
)

/** 临时预览会话管理器，在页面结构变化导致当前预览证据失效时上报 `matcher.stale`。 */
const previews = previewSession(adapter, display, (contextRevision) => {
  report('matcher.stale', { documentEpoch, contextRevision })
})

/**
 * 撤回所有临时交互状态（清空预览高亮、退出点选模式、关闭试用屏蔽）。
 * 在中继断连或检测到登录门禁时调用；不会撤销已生效的长期策略。
 */
function revoke() {
  previews.clear()
  selection.cancel()
  guards.preview()
}

/**
 * 在页面出现显式登录门禁时立即撤回临时态，并返回 `AUTH_EXPIRED` 不可用报告（快照请求直接抛错）。
 *
 * @param method 当前触发认证拦截的控制方法名
 * @returns 统一的不可用预览报告（不泄露任何页面字段）
 */
function authenticationRequired(method: string) {
  revoke()
  if (method === 'capture.snapshot') throw Error('AUTH_EXPIRED')
  return {
    decision: 'unavailable',
    reasonCode: 'AUTH_EXPIRED',
    count: 0,
    source: 'none',
    conflicts: [],
    missingUnits: [],
    targets: [],
    documentEpoch,
    contextRevision: previews.revision(),
    sdkVersion,
  }
}

/**
 * 执行来自 Service Worker 的单文档控制命令：
 * 1. 先校验 `documentEpoch`，防止跨导航错配；
 * 2. 对预览和快照类方法先执行可见登录表单门禁检查；
 * 3. 分发到点选/发现/解析/预览/快照/长期策略等具体子模块。
 *
 * @param command 后台路由过来的控制命令
 * @returns 命令执行结果，由 `documentChannel` 封装为 `result` 回传
 */
function run(command: Command) {
  if (command.documentEpoch !== documentEpoch) throw Error('STALE_DOCUMENT')
  const payload = command.payload ?? {}
  if (
    ['matcher.preview', 'capture.snapshot'].includes(command.method) &&
    requiresLogin(payload.fingerprint?.scope)
  )
    return authenticationRequired(command.method)
  switch (command.method) {
    case 'capture.discover':
      return {
        ...selection.discover(payload.intent, payload.explore, payload.id, payload.referenceId),
        frames: frameViews(),
      }
    case 'capture.resolve':
      return selection.resolve(
        payload.groups ?? [],
        payload.intent ?? '',
        payload.selectedLayerId,
        payload.referenceId,
        payload.strategy,
      )
    case 'capture.hint':
      selection.hint(payload.enabled ? payload.id : undefined)
      break
    case 'capture.layer':
      return selection.layer(payload.id ?? '')
    case 'capture.attested':
      return selection.attested(
        payload.id ?? '',
        payload.fingerprint?.schemaVersion === 1 ? payload.fingerprint : undefined,
      )
    case 'matcher.previewGroup': {
      const fingerprints = payload.fingerprints ?? []
      if (fingerprints.some((fp) => requiresLogin(fp.scope)))
        return { results: fingerprints.map(() => authenticationRequired(command.method)) }
      return previews.previewGroup(fingerprints)
    }
    case 'capture.pick':
      selection.pick()
      break
    case 'capture.stop':
    case 'capture.cancel':
      selection.cancel()
      break
    case 'capture.snapshot':
      return snapshot(adapter, payload.fingerprint, selection.selected())
    case 'matcher.preview':
      return previews.preview(payload)
    case 'matcher.clear':
      previews.clear()
      guards.preview()
      break
    case 'matcher.block':
      return guards.preview(payload.enabled ? payload.fingerprint : undefined, payload.mode)
    case 'policy.apply':
      guards.apply(payload.targets ?? [])
      break
    case 'selector.context':
      return selection.selectorContext(payload.id)
    case 'selector.test':
      return selection.selectorTest(payload.selector ?? '', payload.textFilter, payload.intent)
    default:
      throw Error('UNKNOWN_METHOD')
  }
  return { ok: true }
}

// 在全局捕获阶段（capture: true, passive: false）拦截全部指针、点击、键盘、表单与拖拽输入事件：
// 1. 点选态按下 F8 优先交给 picker 采集悬停浮层（允许从已屏蔽触发器反查其独立未屏蔽浮层）；
// 2. 命中屏蔽守卫时先于业务脚本阻断事件（仅放行 Escape/Tab 保证键盘焦点可逃逸），避免点选绕过已屏蔽区；
// 3. 未被屏蔽拦截时交由点选器处理点选采集或抑制双击余震。
for (const type of [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'touchstart',
  'touchend',
  'click',
  'auxclick',
  'dblclick',
  'contextmenu',
  'keydown',
  'keyup',
  'beforeinput',
  'submit',
  'dragstart',
  'drop',
  'paste',
]) {
  addEventListener(
    type,
    (event) => {
      const path = event.composedPath()
      const target = path.find((node) => node instanceof Element)
      if (!target) return
      if (selection.picking() && event instanceof KeyboardEvent && event.key === 'F8') {
        selection.handle(event, target)
        return
      }
      if (
        guards.intercept(event, path) &&
        !(event instanceof KeyboardEvent && ['Escape', 'Tab'].includes(event.key))
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (['click', 'auxclick', 'keydown', 'contextmenu', 'submit'].includes(type))
          report('matcher.blocked', { type, documentEpoch })
        return
      }
      selection.handle(event, target)
    },
    { capture: true, passive: false },
  )
}
