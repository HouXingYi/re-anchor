/**
 * @file 显式登录门禁（会话过期 / 强制登录弹窗）探测器。
 *
 * 上下游位置：
 * - 上游：由 `content/content.ts`、`content/preview.ts` 与 `picker/popup-evidence.ts` 在执行预览、
 *   快照或核验悬浮面板证据前调用 `requiresLogin`。
 * - 下游：仅基于当前文档和路径上的 Open Shadow 根执行只读 DOM 检查，绝不读取输入框 `value`，
 *   一旦识别出活跃的登录挑战即阻断采集/预览并返回 `AUTH_EXPIRED`，保护用户凭据与避免在登录页误判页面改版。
 */
import { visible, type DomRoot } from '@re-anchor/matcher'
import type { Scope } from '../protocol/wire'

/** 匹配登录提交动作文案的正则（去除空白后全串匹配，避免把普通链接误判为登录按钮）。 */
const login =
  /^(?:(?:立即|重新|账号|帐号|账户|密码)?登[录入](?:系统|账号|账户|平台)?|signin|login|signbackin)$/i

/** 匹配修改/重置/找回密码场景的正则，用于将账户安全设置表单与真正的会话过期登录门禁区分开。 */
const change =
  /(?:修改|变更|更新|重置|找回|设置|忘记|更换).{0,4}密码|(?:change|reset|new|update|forgot)password/i

/**
 * 判断元素在当前视口内是否真实可见且未被透明化或 `inert` 禁用。
 * 会沿父链跨越 ShadowRoot 宿主逐级检查 `opacity: 0`，避免隐藏的预渲染登录弹层误触发门禁。
 *
 * @param el 待检查的 DOM 元素
 * @returns 该元素是否处于视口可见且可交互渲染状态
 */
function shown(el: Element) {
  if (!visible(el) || el.closest('[inert]')) return false
  const rect = el.getBoundingClientRect()
  if (
    !rect.width ||
    !rect.height ||
    rect.right <= 0 ||
    rect.bottom <= 0 ||
    rect.left >= innerWidth ||
    rect.top >= innerHeight
  )
    return false
  for (
    let node: Element | null = el;
    node;
    node = node.parentElement ?? (node.getRootNode() as ShadowRoot).host
  ) {
    if (getComputedStyle(node).opacity === '0') return false
  }
  return true
}

/**
 * 提取标题或提交按钮的静态标签文本（压缩空白并截断到 100 字符）。
 * 严禁读取可编辑控件的 `value` 属性；仅读取 `aria-label`、`input[type=submit]` 的静态 `value` 属性或静态文本内容，
 * 且结果绝不流出本判定函数。
 *
 * @param control 按钮或标题元素
 * @returns 归一化后的紧凑标签串
 */
function label(control: Element) {
  const caption =
    control.getAttribute('aria-label') ||
    (control.matches('input[type=submit]') ? control.getAttribute('value') : control.textContent) ||
    ''
  return caption.slice(0, 100).replace(/\s+/g, '')
}

/**
 * 判断单个密码输入框是否属于一个活跃的登录表单，同时排除“修改密码”“注册新密码”以及孤立密码框。
 *
 * @param password 待检查的 `input[type=password]` 元素
 * @returns 是否构成明确的登录认证门禁
 */
function signInForm(password: HTMLInputElement) {
  if (!shown(password) || password.disabled || password.readOnly) return false
  const form =
    password.form ?? password.closest('[role=form],[role=dialog],main') ?? password.parentElement
  // 含 autocomplete="new-password" 通常是注册或改密表单，不是登录挑战
  if (!form || form.querySelector('[autocomplete~="new-password" i]')) return false
  // 真正登录表单只含单个可见密码框；两个及以上可见密码框通常是修改密码（旧密码+新密码/确认密码）
  if ([...form.querySelectorAll('input[type=password]')].filter(shown).length !== 1) return false
  const actions = [...form.querySelectorAll('button,input[type=submit],[role=button]')].filter(
    shown,
  )
  if (!actions.some((el) => login.test(label(el)))) return false
  const headings = [...form.querySelectorAll('h1,h2,h3,legend,[role=heading]')].filter(shown)
  if ([...headings, ...actions].some((el) => change.test(label(el)))) return false
  // 孤立在无关导航旁的单个密码框不足以判定为登录页；须位于表单/弹窗中、标记 current-password 或同区存在可见账号输入框
  return (
    !!password.form ||
    form.matches('[role=form],[role=dialog]') ||
    password.matches('[autocomplete~="current-password"]') ||
    [
      ...form.querySelectorAll(
        'input[type=email],input[autocomplete~="username"],input[type=text],input:not([type])',
      ),
    ].some(shown)
  )
}

/**
 * 检查单个 DOM 根下是否存在任一活跃登录表单。
 *
 * @param root 文档根或开放 ShadowRoot
 * @returns 是否检测到登录挑战
 */
function prompt(root: DomRoot) {
  return [...root.querySelectorAll<HTMLInputElement>('input[type=password]')].some(signInForm)
}

/**
 * 检测当前文档以及规则作用域沿途的所有 Open Shadow 根中是否出现了可见的显式登录挑战。
 *
 * @param scope 可选的规则作用域，用于深入检查目标所在的 Open Shadow 根
 * @returns 若页面当前要求登录认证则返回 `true`
 */
export function requiresLogin(scope?: Scope) {
  let root: DomRoot = document
  if (prompt(root)) return true
  for (const hop of scope?.roots ?? []) {
    if (hop.kind !== 'openShadow') break
    const hosts: NodeListOf<Element> = root.querySelectorAll(hop.host.css)
    if (hosts.length !== 1 || !hosts[0].shadowRoot) break
    root = hosts[0].shadowRoot
    if (prompt(root)) return true
  }
  return false
}
