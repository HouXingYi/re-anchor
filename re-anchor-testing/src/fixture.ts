import { initialState, transition, versions } from './state'
import { render } from './view'

const state = initialState()
const callbacks: string[] = []

document.addEventListener('change', (event) => {
  const input = event.target
  if (!state.hasSwitcher || !(input instanceof HTMLSelectElement) || input.id !== 'version') return
  if (!Object.hasOwn(versions, input.value)) return
  localStorage.setItem('fixtureVersion', input.value)
  location.reload()
})

// 由合成业务页独立记录回调，便于从页面外验证点选和屏蔽是否真的阻止操作。
function edit(target: HTMLButtonElement) {
  callbacks.push(target.closest('article')?.getAttribute('data-item') || 'address')
  document.querySelector('output')!.textContent =
    '已打开编辑 · ' + callbacks.at(-1) + '　累计 ' + callbacks.length + ' 次'
  document.body.dataset.callbacks = JSON.stringify(callbacks)
}

document.addEventListener('click', (event) => {
  const button = event.composedPath().find((node) => node instanceof HTMLButtonElement)
  if (!button) return
  const { act, orderId } = button.dataset
  if (act === 'edit' || act === 'address') return edit(button)
  if (transition(state, act, orderId)) render(state)
})
render(state)
