/**
 * 本文件职责：
 * 合成测试站点的浏览器端主入口脚本（构建产物为 `dist/fixture.js`），
 * 负责驱动履约订单页的交互状态机、版本切换持久化、编辑回调记录，以及 `/navigation` 跳转验证页渲染。
 *
 * 在本地验证/回归测试中的作用：
 * 注入到合成站点 HTML 页面中模拟真实业务交互；
 * 当页面元素未被屏蔽时，把真实触发的商品编辑/地址编辑回调写入 `document.body.dataset.callbacks`，
 * 供外部 Playwright 或 Electron 测试断言点击、键盘回车与屏蔽遮罩是否生效。
 */
import { initialState, transition, versions } from '../server/state'
import { render } from '../server/view'

// 初始化当前页面状态，并在内存中按点击顺序累计记录已触发的业务回调标识。
const state = initialState()
const callbacks: string[] = []

// 监听自由浏览模式下的“模拟版本”下拉框变更，持久化至 localStorage 后刷新页面生效。
document.addEventListener('change', (event) => {
  const input = event.target
  if (!state.hasSwitcher || !(input instanceof HTMLSelectElement) || input.id !== 'version') return
  if (!Object.hasOwn(versions, input.value)) return
  localStorage.setItem('fixtureVersion', input.value)
  location.reload()
})

/**
 * 记录业务编辑操作回调并更新页面底部反馈浮层与 `body[data-callbacks]` 观测属性。
 * 由合成业务页独立记录回调，便于从页面外验证点选和屏蔽是否真的阻止操作。
 *
 * @param target - 被点击的编辑按钮元素（来自商品行或收货信息卡片）。
 */
function edit(target: HTMLButtonElement) {
  callbacks.push(target.closest('article')?.getAttribute('data-item') || 'address')
  document.querySelector('output')!.textContent =
    '已打开编辑 · ' + callbacks.at(-1) + '　累计 ' + callbacks.length + ' 次'
  document.body.dataset.callbacks = JSON.stringify(callbacks)
}

// 使用 `composedPath()` 统一拦截点击事件，以同时兼容普通文档与双层 Open Shadow DOM 内的按钮。
document.addEventListener('click', (event) => {
  const button = event.composedPath().find((node) => node instanceof HTMLButtonElement)
  if (!button) return
  const { act, orderId } = button.dataset
  if (act === 'edit' || act === 'address') return edit(button)
  if (transition(state, act, orderId)) render(state)
})

/**
 * 渲染 `/navigation` 专用导航与新窗口测试页面。
 * 覆盖普通点击、CSS 悬停隐藏关联链接、具名 target、点击时动态改写 href 的 `_blank` 链接、
 * 异步 `window.open`、指定尺寸弹窗、同页跳转以及 `target="_blank"` 表单提交等边界场景。
 */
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

// 按路由分派渲染逻辑：`/navigation` 呈现跳转专项测试页，其余路由呈现履约订单应用。
if (location.pathname === '/navigation') renderNavigation()
else render(state)
