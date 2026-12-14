import { visible, type DomRoot } from '@re-anchor/matcher'
import type { Scope } from './wire'

const login =
  /^(?:(?:立即|重新|账号|帐号|账户|密码)?登[录入](?:系统|账号|账户|平台)?|signin|login|signbackin)$/i
const change =
  /(?:修改|变更|更新|重置|找回|设置|忘记|更换).{0,4}密码|(?:change|reset|new|update|forgot)password/i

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
function label(control: Element) {
  // Never inspect the value property of editable controls. Only use static
  // labels of headings and submit actions; no text leaves this predicate.
  const caption =
    control.getAttribute('aria-label') ||
    (control.matches('input[type=submit]') ? control.getAttribute('value') : control.textContent) ||
    ''
  return caption.slice(0, 100).replace(/\s+/g, '')
}
function signInForm(password: HTMLInputElement) {
  if (!shown(password) || password.disabled || password.readOnly) return false
  const form =
    password.form ?? password.closest('[role=form],[role=dialog],main') ?? password.parentElement
  if (!form || form.querySelector('[autocomplete~="new-password" i]')) return false
  if ([...form.querySelectorAll('input[type=password]')].filter(shown).length !== 1) return false
  const actions = [...form.querySelectorAll('button,input[type=submit],[role=button]')].filter(
    shown,
  )
  if (!actions.some((el) => login.test(label(el)))) return false
  const headings = [...form.querySelectorAll('h1,h2,h3,legend,[role=heading]')].filter(shown)
  if ([...headings, ...actions].some((el) => change.test(label(el)))) return false
  // A bare password field beside unrelated navigation is not a sign-in form.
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
function prompt(root: DomRoot) {
  return [...root.querySelectorAll<HTMLInputElement>('input[type=password]')].some(signInForm)
}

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
