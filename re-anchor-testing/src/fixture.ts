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

function renderNavigation() {
  document.body.innerHTML = `
    <button id="normal">普通操作</button>
    <style>#named:hover + #blank {visibility: hidden}</style>
    <a id="named" href="/orders?ready=1" target="_black">包裹标题</a>
    <a id="blank" href="/orders" target="_blank"><img width="18" height="18" alt="包裹封面"><span>查看包裹</span></a>
    <button id="open">脚本跳转</button>
    <button id="popup">指定窗口尺寸</button>
    <a id="same" href="/empty?video=2#fragment">同页打开</a>
    <form method="post" target="_blank" action="/?submit=1"><button id="submit">提交</button></form>`
  document.getElementById('normal')!.onclick = () => {
    document.body.dataset.clicked = 'yes'
  }
  // 真实站点经常在点击时才拼接参数。还有的按钮会在下一轮事件循环请求打开链接。
  const anchor = document.querySelector<HTMLAnchorElement>('#blank')!
  anchor.onclick = () => {
    anchor.href = '/orders?case=reorder&ready=1#goods'
  }
  document.getElementById('open')!.onclick = () => {
    document.getElementById('open')!.setAttribute('aria-expanded', 'true')
    setTimeout(
      () => window.open('/orders?case=baseline&ready=1#script', '_blank', 'noopener,noreferrer'),
      95,
    )
  }
  document.getElementById('popup')!.onclick = () => {
    window.open('/?ad=1', '', 'width=240,height=300')
  }
}

if (location.pathname === '/navigation') renderNavigation()
else render(state)
