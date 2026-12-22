/**
 * @file 工作台全链路端到端 UI 与真实 IPC 验证套件（Electron 主进程测试套件）。
 *
 * 【本文件职责】
 * 启动真实 `Studio` 主窗口（无焦点透明显示以保持 Chromium 合成器真实截屏能力）、真实 React 工作台、
 * 原生 `WebContentsView` 与本地夹具站点，通过真实 `window.reAnchor` IPC 与 CDP 输入验证完整业务闭环：
 * 1. 昵称登录、起始页书签增删与最近访问恢复、登出及多账号之间浏览器 LocalStorage 与后端数据彻底隔离；
 * 2. 卡片网格固定卡位点选、已生效屏蔽共存下扩大范围、参考卡位二次核验；
 * 3. AI 辅助采集：畸形正则防脏回写拦截、自然语言修改遮罩、撤销/重做、索引过期自动重试与连续失败保护；
 * 4. 预览开关、直接保存、待保存清单批量保存与逐项快照核验、沙箱 `about:srcdoc` 冻结快照查看与重采更新；
 * 5. 悬浮/滚动面板采集（点击与 F8 热键）、收起后直接与批量保存、触发器替换拒识、已屏蔽触发器独立采集面板；
 * 6. 运行中会话 401 失效后自动关闭原生视图并退回登录页的收尾保护。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（由 `electron . --ra-smoke --ra-ui` 启动，仅用于隔离验证环境，打包便携版时排除）。
 * - 上游调用方：`main.ts`（及 `deploy/local.mjs --check` 验收脚本）。
 * - 下游依赖：`app/studio.ts`（`Studio`）、`browser/browser.ts`（`Page`）、`browser/handshake.ts`、`testing/smoke.ts`（`click`）、`testing/test-fixtures.ts`、`shared/common.ts`。
 */
import assert = require('node:assert/strict')
import { BrowserWindow, WebContentsView } from 'electron'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { api, root, sleep, until, type Input } from '../shared/common'
import { startFixtures } from './test-fixtures'
import { startHandshake } from '../browser/handshake'
import { click } from './smoke'
import { Studio } from '../app/studio'
import { Page } from '../browser/browser'

/**
 * 运行工作台端到端集成测试，驱动真实 React UI 与原生浏览视图核验全部核心交互与安全边界。
 * 要求处于隔离测试模式（`RA_ALLOW_TEST_DATA === '1'`），失败时会把最终页面文本与 `.local/v5-failure.png` 落盘辅助排障。
 */
export async function workbenchTest() {
  assert.equal(process.env.RA_ALLOW_TEST_DATA, '1')
  const site = await startFixtures(0)
  const handshake = await startHandshake()
  const studio = new Studio(handshake.origin, true)
  const win = studio.win,
    wc = win.webContents
  /** 在工作台主窗口渲染进程中执行脚本。 */
  const run = (js: string) => wc.executeJavaScript(js)
  /** 捕获工作台截图保存至仓库 `.local/v5-<name>.png` 供人工视觉验收。 */
  const shot = async (name: string) => {
    await sleep(240)
    writeFileSync(join(root, '.local', 'v5-' + name + '.png'), (await wc.capturePage()).toPNG())
  }
  /** 轮询等待指定 `data-testid` 按钮可见且可用后点击。 */
  const press = (id: string) =>
    until(
      async () =>
        await run(`(()=>{
    const el=Array.from(document.querySelectorAll('[data-testid="${id}"]')).find(el=>el.offsetWidth)
    if(!el || el.disabled || el.getAttribute('aria-disabled')==='true' || !el.offsetWidth)return
    el.click()
    return true
  })()`),
      12000,
      '找不到可操作按钮 ' + id,
    )
  /** 点击左侧工作台导航栏中文本匹配 `name` 的空间切换按钮。 */
  const go = (name: string) =>
    until(
      async () =>
        await run(`(()=>{
    const b=Array.from(document.querySelectorAll('.nav nav button:not(:disabled)')).find(b=>b.offsetWidth&&b.textContent.trim().includes('${name}'))
    if(!b)return
    b.click()
    return true
  })()`),
      6000,
      '无法进入 ' + name,
    )
  try {
    // 保持 Chromium 合成器处于活跃状态以支持真实截屏，同时隐藏任务栏、设为全透明且鼠标穿透，避免抢占焦点。
    win.setSkipTaskbar(true)
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.showInactive()
    await studio.start()
    // 在渲染进程订阅 policy.status 事件，便于后续断言某条屏蔽规则已在客体页面实时生效。
    await run(`window.testPolicyIds = []; window.reAnchor.subscribe(event => {
      if (event.type === 'policy.status') window.testPolicyIds = event.payload.ids
    }); true`)
    /** 等待扩展上报指定目标 ID 进入当前页面实际生效屏蔽集合。 */
    const hit = (id: string) =>
      until(() => run(`window.testPolicyIds.includes(${JSON.stringify(id)}) || undefined`))
    /** 执行昵称登录并进入内置浏览页（支持从起始页输入新网址或点击最近访问卡片）。 */
    const login = async (name: string, start?: 'start-recent') => {
      await until(
        async () =>
          await run("document.querySelector('[data-testid=login-name]')?.offsetWidth||undefined"),
      )
      await run(`(()=>{const box=document.querySelector('[data-testid=login-name]')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(box,${JSON.stringify(name)})
        box.dispatchEvent(new Event('input',{bubbles:true}))
      })()`)
      await press('login-submit')
      await until(
        async () =>
          await run("document.querySelector('[data-testid=start-page]')?.offsetWidth||undefined"),
      )
      assert.equal(win.contentView.children.length, 0)
      if (start) await press(start)
      else {
        await run(`(() => {
          const input = document.querySelector('#start-address')
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(site.origin + '/')})
          input.dispatchEvent(new Event('input', {bubbles: true}))
        })()`)
        await until(() =>
          run(`(() => {
          const button = document.querySelector('.start-address button[type=submit]')
          if (button && !button.disabled) { button.click(); return true }
        })()`),
        )
      }
      await until(
        async () =>
          await run("document.querySelector('[data-testid=pick]')?.offsetWidth||undefined"),
      )
    }
    /** 通过工作台账号菜单执行退出登录，并校验原生视图已卸载、会话置空且业务 API 被拒绝。 */
    const logout = async () => {
      await press('account-menu')
      await press('logout-confirm')
      await until(
        async () =>
          await run("document.querySelector('[data-testid=login-name]')?.offsetWidth||undefined"),
      )
      assert.equal(win.contentView.children.length, 0)
      assert.equal(await studio.dispatch('account.current', {}), null)
      await assert.rejects(studio.dispatch('api', { path: '/workspace' }), /请先登录/)
    }
    // ── 阶段 1：登录、主窗口与客体页面隔离检查、书签与起始页最近访问流程 ──
    await until(
      async () =>
        await run("document.querySelector('[data-testid=login-name]')?.offsetWidth||undefined"),
    )
    await shot('login')
    await login('  StudioA  ')
    const firstUser = await studio.dispatch('account.current', {})
    assert.equal(firstUser.name, 'StudioA')
    assert.equal(firstUser.token, undefined)
    assert.equal((await api('/capabilities')).mode, 'fixture')
    const view = await until(
      () =>
        win.contentView.children.find((c) => c instanceof WebContentsView) as
          | WebContentsView
          | undefined,
    )
    const guest = view.webContents
    await until(() => (guest.getURL() === site.origin + '/' && !guest.isLoading()) || undefined)
    assert.equal(await guest.executeJavaScript('typeof window.reAnchor'), 'undefined')
    if (process.argv.includes('--ra-pages-ui')) {
      const env = await api('/workspace')
      const listing = () => api('/studio?envId=' + env.id)
      const guardedState = await listing()
      // 两种运行时都应只屏蔽命中规则的页面，不生成 DOM 目标。
      const pageUrl = guest.getURL()
      const originalTitle = guest.getTitle()
      await shot('page-entry')
      const rect = await run(
        "document.querySelector('.cap-guide').getBoundingClientRect().toJSON()",
      )
      writeFileSync(
        join(root, '.local', 'v5-page-actions.png'),
        (
          await wc.capturePage({
            x: Math.round(rect.x) - 10,
            y: Math.round(rect.y) - 10,
            width: Math.round(rect.width) + 20,
            height: Math.round(rect.height) + 20,
          })
        ).toPNG(),
      )
      await press('block-current')
      await shot('page-editor')
      await press('preview-page')
      await until(() =>
        run("document.querySelector('[data-testid=page-preview]')?.offsetWidth || undefined"),
      )
      await press('cancel-page')
      await until(() => run("!document.querySelector('[data-testid=save-page]') || undefined"))
      assert.equal(guest.getURL(), pageUrl)
      assert.deepEqual(await listing(), guardedState)
      await until(() => view.getVisible() || undefined)
      await press('pick')
      await sleep(250)
      await click({ wc: guest }, '[data-act="pending"]')
      const draftName = () =>
        run("document.querySelector('[data-testid=draft-name]')?.value || undefined")
      const draft = await until(draftName)
      await press('block-current')
      await until(() =>
        run("document.querySelector('[data-testid=save-page]')?.offsetWidth || undefined"),
      )
      await press('save-page')
      const pageRule = await until(async () =>
        (await listing()).rules.find((r: Input) => r.blockPage),
      )
      assert.ok(new RegExp(pageRule.pattern).test(pageUrl))
      assert.deepEqual(
        (await listing()).targets.map((t: Input) => t.id),
        guardedState.targets.map((t: Input) => t.id),
      )
      assert.equal(
        (await listing()).policies.find((p: Input) => p.id === pageRule.policyId).enabled,
        true,
      )
      await until(() => guest.getURL().includes('/stop.html?ticket=') || undefined)
      await until(() => run("document.body.innerText.includes('命中整页屏蔽规则') || undefined"))
      await until(() => run("document.body.innerText.includes('访问受限') || undefined"))
      await until(() => (view.getVisible() && !guest.isLoadingMainFrame()) || undefined)
      assert.equal(guest.getTitle(), '访问受限 · Re:Anchor')
      await shot('page-block')
      writeFileSync(join(root, '.local', 'v5-stop.png'), (await guest.capturePage()).toPNG())
      await go('访问策略')
      await press('policy-switch')
      await until(
        async () =>
          (await listing()).policies.find((p: Input) => p.id === pageRule.policyId)?.enabled ===
            false || undefined,
      )
      await go('浏览与采集')
      await until(() =>
        run(
          "(()=>{const b=document.querySelector('button[aria-label=刷新]:not(:disabled)'); if(b){b.click();return true}})()",
        ),
      )
      await until(
        () =>
          (guest.getURL() === pageUrl &&
            !guest.isLoading() &&
            guest.getTitle() === originalTitle) ||
          undefined,
      )
      assert.equal(await guest.executeJavaScript('document.readyState'), 'complete')
      assert.equal(await until(draftName), draft)
      assert.equal((await listing()).targets.length, guardedState.targets.length)
      console.log('整页规则创建、动态启停、本地拦截页面与刷新恢复通过')

      return
    }
    assert.equal(
      await run(`(() => {
      const ai = document.querySelector('.cap-split .cap-conversation').getBoundingClientRect()
      const settings = document.querySelector('.cap-split .cap-settings').getBoundingClientRect()
      return ai.top < settings.top
    })()`),
      true,
    )
    // DevTools 必须内嵌于原窗口，并在切换、拖动中保留原采集 DOM 与客体页面。
    const windowCount = BrowserWindow.getAllWindows().length
    const panelWidth = () => run("document.querySelector('.panel').getBoundingClientRect().width")
    const initialWidth = await panelWidth()
    const resizeBy = Math.min(
      120,
      Number(
        await run(
          "document.querySelector('[data-testid=workspace-resizer]').getAttribute('aria-valuemax')",
        ),
      ) - initialWidth,
    )
    assert.ok(resizeBy > 0)
    await run("window.capturePanel = document.querySelector('.panel-body'); true")
    async function openedDevTools() {
      return until(
        () =>
          win.contentView.children.find(
            (child): child is WebContentsView =>
              child instanceof WebContentsView &&
              child.webContents === guest.devToolsWebContents &&
              child.getVisible(),
          ),
        8000,
        'DevTools 未挂载到右侧原生视图',
      )
    }
    async function closedDevTools() {
      await until(
        async () =>
          (!win.contentView.children.some(
            (child) =>
              child instanceof WebContentsView &&
              child.webContents.getURL().startsWith('devtools:'),
          ) &&
            (await run(
              "document.querySelector('[data-testid=devtools-toggle]')?.getAttribute('aria-pressed')==='false'",
            ))) ||
          undefined,
        8000,
        'DevTools 未释放原生视图',
      )
    }
    const f12 = (contents: Electron.WebContents) => {
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'F12' })
      if (!contents.isDestroyed()) contents.sendInputEvent({ type: 'keyUp', keyCode: 'F12' })
    }
    await press('devtools-toggle')
    const tools = await openedDevTools()
    assert.equal(BrowserWindow.getAllWindows().length, windowCount)
    assert.equal(
      await run(
        "document.querySelector('.panel-body') === window.capturePanel && window.capturePanel.hidden",
      ),
      true,
    )
    const divider = await run(`(() => {
      const r=document.querySelector('[data-testid=workspace-resizer]').getBoundingClientRect()
      return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+120)}
    })()`)
    wc.debugger.attach('1.3')
    try {
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        ...divider,
        button: 'none',
        buttons: 0,
      })
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        ...divider,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      })
      await until(() => !view.getVisible() && !tools.getVisible())
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: divider.x - resizeBy,
        y: divider.y,
        button: 'left',
        buttons: 1,
      })
      await until(async () => Math.abs((await panelWidth()) - initialWidth - resizeBy) < 2)
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: divider.x - resizeBy,
        y: divider.y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      })
      await until(() => view.getVisible() && tools.getVisible())
      assert.equal(Math.round(await panelWidth()), Math.round(initialWidth + resizeBy))
    } finally {
      wc.debugger.detach()
    }
    f12(tools.webContents)
    await closedDevTools()
    assert.equal(await run("document.querySelector('.panel-body') === window.capturePanel"), true)
    assert.equal(Math.round(await panelWidth()), Math.round(initialWidth + resizeBy))
    f12(guest)
    await openedDevTools()
    f12(wc)
    await closedDevTools()
    await run(
      "document.querySelector('[data-testid=workspace-resizer]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))",
    )
    await until(async () => Math.round(await panelWidth()) === 400)
    console.log('DevTools 内嵌、快捷键与拖动分栏回归通过')
    const bookmarked = (saved: boolean) =>
      until(() =>
        run(
          `document.querySelector('[data-testid=bookmark-toggle]')?.getAttribute('aria-pressed') === '${saved}' || undefined`,
        ),
      )
    await press('bookmark-toggle')
    await bookmarked(true)
    await press('bookmark-toggle')
    await bookmarked(false)
    assert.equal((await api('/bookmarks')).total, 1)
    assert.equal(await run("!!document.querySelector('.ant-modal')"), false)
    await press('bookmark-toggle')
    await bookmarked(true)
    await press('browser-home')
    await until(
      async () =>
        await run(
          "document.querySelector('.bookmark-tiles')?.textContent?.includes('127.0.0.1')||undefined",
        ),
    )
    await shot('start')
    await press('all-bookmarks')
    await until(
      async () =>
        await run("document.querySelector('.bookmark-rows')?.children.length===2||undefined"),
    )
    await shot('bookmarks')
    await press('bookmark-library-home')
    await press('start-recent')
    await until(() => view.getVisible() || undefined)
    await shot('browse')
    /** 向采集面板 AI 对话框输入自然语言意图并触发提交。 */
    const ask = async (text: string) => {
      await until(
        async () =>
          await run(
            `document.querySelector('[data-testid="intent"]')?.disabled===false||undefined`,
          ),
      )
      await run(`(()=>{const box=document.querySelector('[data-testid="intent"]')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,${JSON.stringify(text)})
        box.dispatchEvent(new Event('input',{bubbles:true}))
      })()`)
      await press('ask-ai')
    }
    /** 等待右侧面板出现本地扩展验证结果文本并返回其内容。 */
    const proof = () =>
      until(
        async () =>
          await run(`document.querySelector('[data-testid="proof"]')?.textContent || undefined`),
        9500,
        '没有看到本地验证结果',
      )
    // 多 Tab 使用同一浏览环境但各自维护 DOM、采集草稿、AI 对话与原生 DevTools。
    const tabsState = () =>
      studio.dispatch('tabs.list', {}) as Promise<{
        tabs: { id: string; url: string }[]
        activeId?: string
      }>
    const activeTabId = (await tabsState()).activeId!
    assert.ok(activeTabId)
    const activeField = (testId: string) =>
      run(
        `Array.from(document.querySelectorAll('[data-testid="${testId}"]')).find(el=>el.offsetWidth)?.value`,
      )
    const activeProof = () =>
      run(
        "Array.from(document.querySelectorAll('[data-testid=proof]')).find(el=>el.offsetWidth)?.textContent",
      )
    const activeConversation = () =>
      run(
        "Array.from(document.querySelectorAll('.cap-messages')).find(el=>el.offsetWidth)?.textContent",
      )
    const selectTab = async (tabId: string) => {
      await press('browser-tab-' + tabId)
      await until(async () => (await tabsState()).activeId === tabId || undefined)
      await until(() =>
        run(
          `document.querySelector('[data-testid="browser-tab-${tabId}"]')?.getAttribute('aria-selected')==='true'||undefined`,
        ),
      )
    }
    await press('pick')
    await sleep(250)
    await click({ wc: guest }, '[data-act="pending"]')
    await until(async () => (await activeProof())?.includes('1 项') || undefined)
    await ask('保留刚选中的待发货按钮')
    await until(async () =>
      run(
        "Array.from(document.querySelectorAll('.cap-assistant')).some(el=>el.offsetWidth)||undefined",
      ),
    )
    const nameA = await activeField('draft-name')
    const conversationA = await activeConversation()
    assert.ok(nameA && conversationA?.includes('待发货'))
    await guest.executeJavaScript("localStorage.setItem('tab-regression','shared-session')")
    await press('tab-new')
    const tabB = await until(async () => {
      const state = await tabsState()
      return state.tabs.length === 2 && state.activeId !== activeTabId
        ? state.tabs.find((tab) => tab.id === state.activeId)
        : undefined
    })
    assert.equal(tabB.url, '')
    await until(() =>
      run("document.querySelector('[data-testid=start-page]')?.offsetWidth||undefined"),
    )
    await run(`(() => {
      const input = document.querySelector('#start-address')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(site.origin + '/')})
      input.dispatchEvent(new Event('input', {bubbles: true}))
      return true
    })()`)
    await until(() =>
      run(`(() => {
        const button=document.querySelector('.start-address button[type=submit]')
        if(button&&!button.disabled){button.click();return true}
      })()`),
    )
    const viewB = await until(() =>
      win.contentView.children.find(
        (child): child is WebContentsView =>
          child instanceof WebContentsView &&
          child.webContents !== guest &&
          child.getVisible() &&
          child.webContents.getURL() === site.origin + '/',
      ),
    )
    const guestB = viewB.webContents
    await until(() => !guestB.isLoading() || undefined)
    assert.equal(guest.isDestroyed(), false)
    assert.equal(
      await guestB.executeJavaScript("localStorage.getItem('tab-regression')"),
      'shared-session',
    )
    assert.equal(await activeField('draft-name'), undefined)
    await press('pick')
    await sleep(250)
    await click({ wc: guestB }, '[data-act="store"]')
    await until(async () => (await activeProof())?.includes('1 项') || undefined)
    const nameB = await activeField('draft-name')
    const conversationB = await activeConversation()
    assert.ok(nameB && nameA !== nameB)
    await selectTab(activeTabId)
    await until(
      async () => (view.getVisible() && (await activeProof())?.includes('1 项')) || undefined,
    )
    assert.equal(await activeField('draft-name'), nameA)
    assert.equal(await activeConversation(), conversationA)
    await assert.rejects(studio.dispatch('capture.pick', { tabId: tabB.id }))
    // 明确指定旧标签的清理命令允许完成，但不得清除当前活动页的草稿。
    await studio.dispatch('capture.cancel', { tabId: tabB.id })
    assert.equal(await activeField('draft-name'), nameA)
    // 即使用户在一次 AI 请求等待期间切走再切回来，迟到响应也不能覆盖原草稿。
    const fetchBeforeTabs = globalThis.fetch
    let analysisStarted = false
    let finishAnalysis!: (value: Response) => void
    const pendingAnalysis = new Promise<Response>((resolve) => {
      finishAnalysis = resolve
    })
    try {
      globalThis.fetch = async (resource, init) => {
        if (!String(resource).endsWith('/api/v1/analyze')) return fetchBeforeTabs(resource, init)
        analysisStarted = true
        return pendingAnalysis
      }
      await ask('迟到的 AI 响应测试')
      await until(() => analysisStarted || undefined)
      await selectTab(tabB.id)
      assert.equal(await activeField('draft-name'), nameB)
      await selectTab(activeTabId)
      finishAnalysis(
        Response.json({
          status: 'ready',
          selector: '[data-act="store"]',
          name: '迟到结果',
          reason: '迟到结果不应写入',
          source: 'fixture',
        }),
      )
      await sleep(500)
      assert.equal(await activeField('draft-name'), nameA)
      assert.ok(!(await activeConversation())?.includes('迟到结果不应写入'))
    } finally {
      finishAnalysis(Response.json({ status: 'clarify', reason: '测试结束', source: 'fixture' }))
      globalThis.fetch = fetchBeforeTabs
    }
    await press('devtools-toggle')
    await openedDevTools()
    await selectTab(tabB.id)
    await closedDevTools()
    assert.equal(await activeField('draft-name'), nameB)
    assert.equal(await activeConversation(), conversationB)
    await selectTab(activeTabId)
    await press('tab-close-' + tabB.id)
    await press('tab-close-confirm')
    await until(
      async () => ((await tabsState()).tabs.length === 1 && guestB.isDestroyed()) || undefined,
    )
    assert.equal(await activeField('draft-name'), nameA)
    await run(
      "Array.from(document.querySelectorAll('button')).find(b=>b.offsetWidth&&b.textContent==='放弃草稿').click();true",
    )
    await until(async () => !(await activeField('draft-name')) || undefined)
    await guest.executeJavaScript("localStorage.removeItem('tab-regression')")
    console.log('多 Tab 同网址独立采集、AI 对话、清理路由与 DevTools 联动通过')
    // ── 阶段 2：网格卡片固定卡位点选、已屏蔽卡片共存扩大范围与参考卡位二次核验 ──
    const cardFixture = `<div id="workbench-card-fixture">
      <style>
        #workbench-card-grid { display:grid; grid-template-columns:repeat(5,118px); grid-auto-rows:94px; gap:8px; width:622px }
        #workbench-card-grid .feature-cover { grid-area:1 / 1 / 3 / 3 }
        #workbench-card-grid .video-cover { display:block; height:58px }
        #workbench-card-grid img { display:block; width:100%; height:100% }
        #workbench-card-grid h3 { margin:0; font-size:14px }
      </style>
      <div id="workbench-card-grid">
        <a class="feature-cover" href="/feature"><img alt="轮播图"></a>
        ${Array.from(
          { length: 6 },
          (_, i) => `<div class="video-tile" data-card-index="${i}">
            <a class="video-cover" href="/video/example-${i}" aria-label="推荐视频 ${i + 1} 的封面"><img alt=""></a>
            <h3><a class="video-title" href="/video/example-${i}">推荐视频 ${i + 1}</a></h3>
          </div>`,
        ).join('')}
      </div>
    </div>`
    await guest.executeJavaScript(`(() => {
      document.body.insertAdjacentHTML('afterbegin', ${JSON.stringify(cardFixture)})
      scrollTo(0, 0)
    })()`)
    const onPageEvent = Page.prototype.onEvent
    let selectedCard: { page: Page; fingerprint: Input } | undefined
    try {
      Page.prototype.onEvent = function (type, payload) {
        if (this.wc === guest && type === 'capture.picked') {
          const { fingerprint } = payload as { fingerprint: Input }
          selectedCard = { page: this, fingerprint }
        }
        return onPageEvent.call(this, type, payload)
      }
      await press('pick')
      await click({ wc: guest }, '#workbench-card-grid [data-card-index="1"] .video-cover img')
      assert.match(await proof(), /已高亮 1 张卡片/)
    } finally {
      Page.prototype.onEvent = onPageEvent
    }
    assert.ok(selectedCard)
    assert.match(
      await run(`document.querySelector('[data-testid="fixed-card-slot"]')?.textContent || ''`),
      /换一换后仍屏蔽这里/,
    )
    await press('confirm-target')
    await press('open-collection')
    const cardRow = await until(
      async () =>
        await run(
          `document.querySelector('[data-testid="collection-item"]')?.innerText || undefined`,
        ),
    )
    assert.match(cardRow, /第\s*1\s*行第\s*2\s*列/)
    assert.match(cardRow, /已核验 · 1 处/)
    await press('collection-remove')
    await press('collection-back')
    const originalFetch = globalThis.fetch
    const secondCardId = 'fixture-covered-second-card'
    let secondCardBlocked = false
    const fixedSlot = () =>
      run(`document.querySelector('[data-testid="fixed-card-slot"]')?.textContent`)
    const draftNameAtCard = () => run(`document.querySelector('[data-testid="draft-name"]')?.value`)
    const thirdSlot = /第\s*1\s*行第\s*3\s*列/
    const { page: cardPage, fingerprint } = selectedCard
    try {
      Page.prototype.onEvent = function (type, payload) {
        if (this === cardPage && type === 'policy.status')
          secondCardBlocked = (payload as { ids: string[] }).ids.includes(secondCardId)
        return onPageEvent.call(this, type, payload)
      }
      await cardPage.command('policy.apply', {
        url: guest.getURL(),
        targets: [
          {
            id: secondCardId,
            fingerprint,
            enabled: true,
            revision: 1,
            mask: 'overlay',
          },
        ],
      })
      await until(() => secondCardBlocked || undefined, 7000, '第二张卡片没有进入实际屏蔽状态')
      await press('pick')
      await click({ wc: guest }, '#workbench-card-grid [data-card-index="2"] .video-cover img')
      assert.match(await proof(), /已高亮 1 张卡片/)
      assert.match(await draftNameAtCard(), thirdSlot)

      const coverName = '推荐视频 3 的封面'
      const expandedName = '第三张视频卡片的封面和标题'
      const expandIntent = '扩大范围，包含下面的标题要一起屏蔽的'
      let modelCalls = 0
      globalThis.fetch = async (resource, init) => {
        if (!String(resource).endsWith('/api/v1/analyze')) return originalFetch(resource, init)
        const input = JSON.parse(String(init?.body))
        const cover = input.elements.find(
          (item: Input) => item.role === 'link' && item.name === coverName,
        )
        const title = input.elements.find(
          (item: Input) => item.role === 'link' && item.name === '推荐视频 3',
        )
        assert.ok(cover?.id && title?.id)
        const expand = input.intent === expandIntent
        if (expand) assert.equal(input.selection?.id, cover.id)
        modelCalls++
        return Response.json({
          status: 'found',
          action: 'replace',
          groups: [
            {
              name: expand ? expandedName : coverName,
              ids: expand ? [cover.id, title.id] : [cover.id],
            },
          ],
          source: 'fixture',
          reason: expand ? '扩大同一卡片的范围。' : '选定这张卡片的封面。',
        })
      }
      await ask('第三张先只屏蔽封面')
      await until(async () => (await draftNameAtCard()) === coverName || undefined)
      assert.match(await proof(), /已高亮 1 项/)
      assert.equal(await fixedSlot(), undefined)

      await ask(expandIntent)
      await until(async () => (await fixedSlot())?.includes('换一换后仍屏蔽这里') || undefined)
      assert.match(await proof(), /已高亮 1 张卡片/)
      assert.match(await run(`document.querySelector('.cap-match-scope')?.textContent`), thirdSlot)
      assert.equal(modelCalls, 2)
      assert.equal(secondCardBlocked, true)
    } finally {
      globalThis.fetch = originalFetch
      Page.prototype.onEvent = onPageEvent
      await cardPage.command('policy.apply', { url: guest.getURL(), targets: [] })
    }
    await run(
      "Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='放弃草稿').click()",
    )
    const commandForReference = Page.prototype.command
    const resolvedRequests: Input[] = []
    let pickerStarts = 0
    let verifiedCells: Input[] | undefined
    const scopeIntent = '只匹配前两个推荐卡位，按画面从左到右'
    try {
      Page.prototype.command = async function (method, payload = {}) {
        const result = await commandForReference.call(this, method, payload)
        if (this === cardPage && method === 'capture.pick') pickerStarts++
        if (method === 'matcher.preview' && payload.fingerprint?.target?.layoutGroup?.cells)
          verifiedCells = payload.fingerprint.target.layoutGroup.cells
        return result
      }
      await press('pick')
      await until(() => pickerStarts === 1 || undefined)
      await click({ wc: guest }, '#workbench-card-grid [data-card-index="0"] .video-cover img')
      assert.match(await proof(), /已高亮 1 张卡片/)
      globalThis.fetch = async (resource, init) => {
        if (!String(resource).endsWith('/api/v1/analyze')) return originalFetch(resource, init)
        const data = JSON.parse(String(init?.body))
        resolvedRequests.push(data)
        assert.equal(data.intent, scopeIntent)
        const current = data.draft?.targets?.[0]?.fingerprint?.target?.layoutGroup
        assert.equal(current.column, 1)
        if (!data.reference) {
          return Response.json({
            status: 'clarify',
            groups: [],
            needsReference: true,
            reason: '需要明确卡片区域。',
            question: '请点一张同组卡片作为参考。',
            source: 'fixture',
          })
        }
        const first = data.elements.find(({ name }: Input) => /第1行第1列/.test(name))
        const second = data.elements.find(({ name }: Input) => /第1行第2列/.test(name))
        assert.ok(first?.id && second?.id)
        assert.equal(data.reference.id, second.id)
        return Response.json({
          status: 'found',
          action: 'replace',
          groups: [{ name: '推荐区前两个卡位', ids: [first.id, second.id] }],
          source: 'fixture',
          reason: '核对前两个卡位。',
        })
      }
      await ask(scopeIntent)
      await press('pick-reference')
      await until(() => pickerStarts === 2 || undefined)
      await click({ wc: guest }, '#workbench-card-grid [data-card-index="1"] .video-cover img')
      await until(async () => (await proof()).includes('2 个卡位') || undefined)
      assert.match(await run("document.querySelector('.cap-reference')?.textContent"), /第2列/)
      assert.equal(resolvedRequests.length, 2)
      assert.deepEqual(verifiedCells, [
        { row: 1, column: 1 },
        { row: 1, column: 2 },
      ])
      await run(
        "Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='放弃草稿').click()",
      )
    } finally {
      globalThis.fetch = originalFetch
      Page.prototype.command = commandForReference
    }
    await guest.executeJavaScript("document.getElementById('workbench-card-fixture').remove()")
    // ── 阶段 3：无点选自然语言采集、畸形正则防脏回写、遮罩切换与撤销/重做 ──
    await ask('屏蔽待发货')
    assert.match(await proof(), /1 项/)
    const conversation = await run("document.querySelector('.cap-messages').textContent")
    const beforeDevTools = await proof()
    await press('devtools-toggle')
    await openedDevTools()
    await press('devtools-close')
    await closedDevTools()
    assert.equal(await run("document.querySelector('.cap-messages').textContent"), conversation)
    assert.equal(await proof(), beforeDevTools)
    const selectedMask = () =>
      run("document.querySelector('.cap-masks input:checked')?.closest('label')?.textContent")
    assert.equal(await selectedMask(), '遮罩')
    // 复现模型声称修改成功但在正则中混入乱码/自然语言的场景：必须被本地拦截且不改动草稿。
    const originalPattern = await run(`document.querySelector('[aria-label="完整网址正则"]').value`)
    try {
      globalThis.fetch = async (resource, init) => {
        if (!String(resource).endsWith('/api/v1/analyze')) return originalFetch(resource, init)
        const reply = {
          status: 'update',
          action: 'update',
          groups: [],
          source: 'external',
          reason: '错误地声称修改成功',
          pattern: '^https://www(?!xxx)question我误入了无意义字符串，需重写',
        }
        return Response.json(reply)
      }
      await ask('所有的视频都屏蔽这个')
      await until(
        async () => await run(`document.body.innerText.includes('未修改草稿')||undefined`),
      )
      assert.equal(
        await run(`document.querySelector('[aria-label="完整网址正则"]').value`),
        originalPattern,
      )
      assert.equal(await run(`document.body.innerText.includes('错误地声称修改成功')`), false)
    } finally {
      globalThis.fetch = originalFetch
    }
    await ask('改成模糊屏蔽')
    await until(
      async () =>
        await run(
          `document.querySelector('.cap-masks input:checked')?.closest('label')?.textContent === '模糊' || undefined`,
        ),
    )
    await press('undo')
    await press('redo')
    await proof()
    await run(
      `Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='放弃草稿').click()`,
    )
    const env = await api('/workspace')
    const listing = () => api('/studio?envId=' + env.id)
    assert.equal((await listing()).targets.length, 0)
    // 模拟首次索引在解析前过期：要求触发带 explore=true 的新索引重查且只记一条撤销栈；连续两次过期必须停止且不改动草稿。
    const command = Page.prototype.command
    const lookups: string[] = []
    const explorations: boolean[] = []
    try {
      Page.prototype.command = async function (method, payload = {}) {
        if (method === 'capture.discover') explorations.push(!!payload.explore)
        if (method === 'capture.resolve') {
          const [{ name, ids }] = payload.groups
          lookups.push(ids[0])
          if (lookups.length !== 2)
            return { picks: [], unresolved: [name], issues: [{ name, code: 'stale' }] }
        }
        return command.call(this, method, payload)
      }
      await ask('屏蔽待发货')
      assert.match(await proof(), /1 项/)
      assert.deepEqual(explorations, [false, true])
      assert.notEqual(lookups[0], lookups[1])
      await press('undo')
      await until(
        async () => await run("!document.querySelector('[data-testid=proof]')||undefined"),
      )
      await ask('屏蔽待发货')
      await until(
        async () =>
          await run(
            "document.querySelector('.cap-messages').innerText.includes('页面内容已更新')||undefined",
          ),
      )
      assert.deepEqual(explorations, [false, true, false, true])
      assert.equal(lookups.length, 4)
      assert.equal(await run("!!document.querySelector('[data-testid=proof]')"), false)
      await run(
        "Array.from(document.querySelectorAll('button')).find(b=>['放弃草稿','清空对话'].includes(b.textContent)).click()",
      )
    } finally {
      Page.prototype.command = command
    }
    await press('pick')
    await sleep(250)
    await click({ wc: guest }, '[data-act="pending"]')
    assert.match(await proof(), /已高亮 1 项/)
    assert.equal(
      await run(`document.querySelector('[data-testid="confirm-target"]')?.disabled`),
      false,
    )
    assert.equal(await selectedMask(), '遮罩')
    // 构造单分组 append 回复，验证单目标工作台会正确替换为当前点选而非误追加成双目标。
    try {
      globalThis.fetch = async (resource, init) => {
        if (!String(resource).endsWith('/api/v1/analyze')) return originalFetch(resource, init)
        const input = JSON.parse(String(init?.body))
        assert.equal(input.singleTarget, true)
        const anchor = input.selection
        assert.ok(anchor?.id && anchor.name.includes('待发货'), '当前真实点选未传入 AI')
        return Response.json({
          status: 'found',
          action: 'append',
          groups: [{ name: '待发货（本轮）', ids: [anchor.id] }],
          source: 'fixture',
          reason: '定位到当前点选。',
        })
      }
      await ask('把刚点选的待发货按钮设成当前屏蔽目标')
      await until(
        async () =>
          await run(
            "document.querySelector('[data-testid=draft-name]')?.value==='待发货（本轮）'||undefined",
          ),
      )
      assert.match(await proof(), /1 项/)
    } finally {
      globalThis.fetch = originalFetch
    }
    await shot('confirm')
    // 预览态仅作用于当前草稿，收起设置面板后仍保留退出预览按钮。
    await press('mask-preview')
    await until(
      async () =>
        await run(
          `document.querySelector('[data-testid="mask-preview"]')?.getAttribute('aria-pressed')==='true'||undefined`,
        ),
    )
    await press('collapse-settings')
    await press('mask-preview')
    await until(
      async () =>
        await run(
          `document.querySelector('[data-testid="proof"]')?.textContent.includes('高亮')||undefined`,
        ),
    )
    assert.equal((await listing()).targets.length, 0)
    await press('collapse-settings')
    for (const id of ['rules', 'advanced']) {
      await press(id)
      assert.ok(
        await run(`document.querySelector('[data-testid="${id}"]').closest('details').open`),
      )
      await press(id)
    }
    await press('confirm-target')
    assert.equal((await listing()).targets.length, 0)
    await press('open-collection')
    await until(
      async () =>
        await run(
          "document.querySelectorAll('[data-testid=collection-item]').length===1||undefined",
        ),
    )
    assert.equal(guest.getURL(), site.origin + '/')
    await press('collection-all')
    await press('collection-save')
    const target = await until(async () => (await listing()).targets[0])
    assert.equal(target.mask, 'overlay')
    await until(async () => await run(`document.body.innerText.includes('已保存「')||undefined`))
    await go('访问策略')
    await shot('policies')
    const targetState = () =>
      run(`document.querySelector('[data-testid="target-switch"]')?.closest('label')?.innerText`)
    assert.match(await targetState(), /策略已停用/)
    await press('policy-switch')
    await until(async () => (await listing()).policies[0]?.enabled || undefined)
    await hit(target.id)
    await until(async () => (await targetState())?.trim() === '已开启' || undefined)
    const current = await api('/targets/' + target.id)
    assert.equal(current.snapshot.expected.length, 1)
    await press('policy-switch')
    await until(async () => (await listing()).policies[0]?.enabled === false || undefined)
    await until(() => run("document.querySelector('.target-name')?.offsetWidth || undefined"))
    await run("document.querySelector('.target-name').click()")
    await press('open-target-snapshot')
    const frozen = await until(() =>
      run(`(() => {
      const frame = document.querySelector('[data-testid=target-snapshot] iframe')
      if (frame) return { sandbox: frame.getAttribute('sandbox'), markup: frame.srcdoc }
    })()`),
    )
    assert.equal(frozen.sandbox, '')
    assert.equal((frozen.markup.match(/data-frozen-target=/g) ?? []).length, 1)
    await until(
      () => wc.mainFrame.frames.some((frame) => frame.url === 'about:srcdoc') || undefined,
    )
    await run(`document.querySelector('[data-testid=target-snapshot] [aria-label="返回"]').click()`)
    await press('recapture-target')
    const recaptureCommand = Page.prototype.command
    let picking = false
    try {
      Page.prototype.command = async function (method, payload) {
        const result = await recaptureCommand.call(this, method, payload)
        if (this.wc === guest && method === 'capture.pick') picking = true
        return result
      }
      await press('repick')
      await until(() => picking || undefined)
      await click({ wc: guest }, '[data-act="pending"]')
      await until(() =>
        run(`(() => {
        const name = document.querySelector('[data-testid=draft-name]')?.value
        return name && name !== ${JSON.stringify(current.name)} ? name : undefined
      })()`),
      )
      assert.match(await proof(), /1 项/)
    } finally {
      Page.prototype.command = recaptureCommand
    }
    await press('save-target')
    const recaptured = await until(async () => {
      const detail = await api('/targets/' + target.id)
      return detail.revision === current.revision + 1 ? detail : undefined
    })
    assert.equal(recaptured.mask, target.mask)
    assert.equal(recaptured.snapshot.expected.length, 1)
    const draftName = () => run("document.querySelector('[data-testid=draft-name]')?.value")
    await ask('屏蔽重置')
    assert.match(await proof(), /1 项/)
    const queuedReset = await draftName()
    await press('confirm-target')
    await ask('屏蔽北岸直营店')
    assert.match(await proof(), /1 项/)
    const queuedStore = await draftName()
    await press('confirm-target')
    assert.ok(queuedReset && queuedStore && queuedReset !== queuedStore)

    await press('pick')
    await sleep(250)
    await click({ wc: guest }, '[data-act="page1"]')
    assert.match(await proof(), /1 项/)
    const directName = await draftName()
    assert.ok(directName && directName !== queuedReset && directName !== queuedStore)
    assert.equal((await listing()).targets.length, 1)
    await press('save-target')
    const direct = await until(
      async () => {
        const { targets } = await listing()
        if (targets.length === 2 && targets.some((item: Input) => item.id === target.id))
          return targets.find((item: Input) => item.name === directName)
      },
      9500,
      '直接保存没有单独提交当前目标',
    )
    assert.equal((await api('/targets/' + direct.id)).snapshot.expected.length, 1)

    await press('pick')
    await sleep(250)
    await click({ wc: guest }, '[data-act="all"]')
    await proof()
    const unfinished = await run("document.querySelector('[data-testid=draft-name]')?.value")
    assert.ok(unfinished)
    await press('open-collection')
    await until(
      async () =>
        await run(
          "document.querySelectorAll('[data-testid=collection-item]').length===2||undefined",
        ),
    )
    const pendingNames = await run(
      "[...document.querySelectorAll('[data-testid=collection-item] strong')].map((el) => el.textContent)",
    )
    assert.deepEqual(pendingNames.sort(), [queuedReset, queuedStore].sort())
    assert.equal((await listing()).targets.length, 2)
    assert.equal(guest.getURL(), site.origin + '/')
    assert.ok(win.contentView.children.includes(view))
    assert.equal(view.getVisible(), true)
    await shot('collection')
    await press('collection-select')
    await press('collection-save')
    await until(async () => (await listing()).targets.length === 3 || undefined)
    await until(
      async () =>
        await run(
          "document.querySelectorAll('[data-testid=collection-item]').length===1||undefined",
        ),
    )
    await press('collection-back')
    assert.equal(await run("document.querySelector('[data-testid=draft-name]')?.value"), unfinished)
    await press('open-collection')
    await press('collection-all')
    await press('collection-save')
    const batch = await until(
      async () => {
        const state = await listing()
        if (state.targets.length === 4)
          return state.targets.filter((t: Input) => t.id !== target.id && t.id !== direct.id)
      },
      9500,
      '清单剩余目标未保存',
    )
    for (const stored of batch) {
      const detail = await api('/targets/' + stored.id)
      assert.equal(detail.snapshot.expected.length, 1)
    }
    await press('collection-back')
    await run(
      "Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='放弃草稿').click()",
    )
    // ── 阶段 4：退出切换账号验证 LocalStorage 与后端权限隔离，再切回原账号恢复现场 ──
    await guest.executeJavaScript("localStorage.setItem('account-test', 'private')")
    await logout()
    await login('StudioB')
    assert.equal((await api('/bookmarks')).total, 1)
    const secondGuest = (win.contentView.children[0] as WebContentsView).webContents
    await until(
      () => (secondGuest.getURL() === site.origin + '/' && !secondGuest.isLoading()) || undefined,
    )
    assert.equal(await secondGuest.executeJavaScript("localStorage.getItem('account-test')"), null)
    assert.notEqual((await api('/workspace')).id, env.id)
    await assert.rejects(listing())
    await assert.rejects(api('/targets/' + target.id))
    await assert.rejects(api('/workspace/' + env.id))
    await assert.rejects(
      studio.dispatch('view.navigate', { envId: env.id, url: site.origin + '/' }),
    )
    await logout()
    await login('studioa', 'start-recent')
    assert.equal((await api('/bookmarks')).total, 2)
    assert.deepEqual(await studio.dispatch('account.current', {}), firstUser)
    assert.equal((await listing()).targets.length, 4)
    const restored = (win.contentView.children[0] as WebContentsView).webContents
    await until(
      () => (restored.getURL() === site.origin + '/' && !restored.isLoading()) || undefined,
    )
    assert.equal(
      await restored.executeJavaScript("localStorage.getItem('account-test')"),
      'private',
    )
    // ── 阶段 5：悬浮滚动面板与互斥菜单采集（含点击/F8、重开预览、触发器换新拒绝与已屏蔽触发器独立采集） ──
    const tallPanels = [
      { key: 'archive', label: '资料' },
      { key: 'activity', label: '动态历史' },
    ]
    const menuFixture = `<div id="workbench-menus">
      <style>
        #workbench-menus { position:relative; height:38px; display:flex; gap:clamp(8px,12vw,126px) }
        .workbench-menu-owner { position:relative }
        .workbench-menu-owner button { height:32px }
        .workbench-menu-panel { display:none; position:absolute; top:100%; left:0; width:150px; height:112px;
          box-sizing:border-box; padding:12px; background:white; z-index:30 }
        .workbench-menu-owner:hover .workbench-menu-panel { display:block }
        .workbench-menu-panel.fixture-scroll-surface { width:205px; height:60vh; overflow-y:auto }
        .fixture-scroll-surface strong { display:block; line-height:26px }
        .fixture-scroll-surface a { display:block; line-height:37px }
      </style>
      ${['投稿', '消息']
        .map(
          (label, index) => `
        <div class="workbench-menu-owner" id="workbench-menu-owner-${index}">
          <button id="workbench-menu-trigger-${index}" aria-controls="workbench-menu-panel-${index}">${label}</button>
          <div class="workbench-menu-panel menu-popover" id="workbench-menu-panel-${index}" aria-label="${label}面板">
            <button id="workbench-menu-option-${index}">${label}管理</button>
          </div>
        </div>`,
        )
        .join('')}
      ${tallPanels
        .map(
          ({ key, label }) => `<div class="workbench-menu-owner" id="fixture-owner-${key}">
          <button id="workbench-menu-trigger-${key}">${label}</button>
          <div class="workbench-menu-panel fixture-scroll-surface" id="workbench-menu-panel-${key}">
            <strong>${label}目录</strong>
            ${Array.from(
              { length: 68 },
              (_, i) => `<a href="/${key}/item-${i + 1}">${label}条目 ${i + 1}</a>`,
            ).join('')}
          </div>
        </div>`,
        )
        .join('')}
    </div>`
    await restored.executeJavaScript(`(() => {
      document.body.insertAdjacentHTML('afterbegin', ${JSON.stringify(menuFixture)})
      scrollTo(0,0)
      window.menuClicks = 0
      window.triggerClicks = 0
      document.querySelector('#workbench-menu-option-0').onclick = () => ++window.menuClicks
      document.querySelector('#workbench-menu-trigger-0').onclick = () => ++window.triggerClicks
    })()`)
    const move = async (selector: string) => {
      const point = await restored.executeJavaScript(`(() => {
        const r=document.querySelector('${selector}').getBoundingClientRect()
        return {x:Math.floor(r.x+r.width/2),y:Math.floor(r.y+r.height/2)}
      })()`)
      const cdp = restored.debugger
      if (!cdp.isAttached()) {
        cdp.attach()
        await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
      }
      await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
    }
    const closeMenus = async () => {
      const y = await restored.executeJavaScript('Math.floor(innerHeight * .9)')
      await restored.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: 2,
        y,
      })
    }
    const menuTrigger = (key: string) => '#workbench-menu-trigger-' + key
    const menuPanel = (key: string) => '#workbench-menu-panel-' + key
    const showMenu = async (key: string) => {
      await move(menuTrigger(key))
      await until(
        async () =>
          (await restored.executeJavaScript(
            `document.querySelector('${menuPanel(key)}').offsetHeight`,
          )) || undefined,
      )
    }
    const closedMenu = async (panel: string) => {
      await closeMenus()
      await until(async () =>
        (await restored.executeJavaScript(`document.querySelector('${panel}').offsetHeight`)) === 0
          ? true
          : undefined,
      )
    }
    const menuOutline = async (panel: string, style: RegExp) => {
      const corners = await restored.executeJavaScript(`(() => {
        const {left,top,right,bottom} = document.querySelector('${panel}').getBoundingClientRect()
        return [left,top,right,top,right,bottom,left,bottom]
      })()`)
      const cdp = restored.debugger
      await until(
        async () => {
          const { root } = await cdp.sendCommand('DOM.getDocument', { depth: -1, pierce: true })
          const html = root.children.find((node: Input) => node.nodeName === 'HTML')
          const overlay = html.children.find(
            (node: Input) => node.shadowRoots?.length && node.attributes?.includes('inert'),
          )
          for (const box of overlay?.shadowRoots[0]?.children ?? []) {
            if (!style.test(box.attributes.join('|'))) continue
            const geometry = await cdp
              .sendCommand('DOM.getBoxModel', { nodeId: box.nodeId })
              .catch(() => undefined)
            if (
              geometry?.model.border.every(
                (value: number, i: number) => Math.abs(value - corners[i]) < 1,
              )
            )
              return true
          }
        },
        6000,
        '未找到与悬浮面板边界重合的覆盖层 ' + panel,
      )
    }
    const savePathsReady = () =>
      until(() =>
        run(`['confirm-target','save-target'].every(id=>{
          const button=document.querySelector('[data-testid="'+id+'"]')
          return button?.offsetWidth && !button.disabled
        }) || undefined`),
      )
    const menuStatus = (text: string) =>
      until(() =>
        run(
          `document.querySelector('[data-testid="proof"]')?.textContent.includes(${JSON.stringify(text)}) || undefined`,
        ),
      )
    const startMenuPicker = async (button: string) => {
      const original = Page.prototype.command
      let ready = false
      try {
        Page.prototype.command = async function (method, payload) {
          const result = await original.call(this, method, payload)
          if (this.wc === restored && method === 'capture.pick') ready = true
          return result
        }
        await press(button)
        await until(() => ready || undefined, 6000, '内置网页未收到点选命令')
      } finally {
        Page.prototype.command = original
      }
    }
    /** 通过 CDP 模拟鼠标悬停并完整走完一次纵向滚动悬浮面板的点选与收起校验流程。 */
    async function pickTallPanel(key: string, button = 'pick') {
      const panel = menuPanel(key)
      await startMenuPicker(button)
      await showMenu(key)
      const dimensions = await restored.executeJavaScript(`(() => {
        const node=document.querySelector('${panel}')
        return { fraction:node.offsetHeight/innerHeight, scroll:node.scrollHeight, links:node.querySelectorAll('a').length }
      })()`)
      assert.ok(
        dimensions.fraction > 0.52 && dimensions.fraction < 0.85,
        JSON.stringify(dimensions),
      )
      assert.ok(dimensions.scroll > 2400 && dimensions.links > 64, JSON.stringify(dimensions))
      const heading = panel + ' strong'
      await move(heading)
      await menuOutline(panel, /rgb\(7, 87, 255\)|#0757ff/)
      await click({ wc: restored }, heading)
      await menuOutline(panel, /rgb\(239, 73, 0\)|#ef4900/)
      await menuStatus('已高亮所选悬浮范围')
      await closedMenu(panel)
      await menuStatus('面板已收起')
      await savePathsReady()
    }

    const directMenuKey = tallPanels[0].key
    await pickTallPanel(directMenuKey)
    await press('mask-preview')
    await menuStatus('预览已开启')
    await showMenu(directMenuKey)
    await menuOutline(menuPanel(directMenuKey), /rgb\(229, 234, 243\)|#e5eaf3/)
    await menuStatus('正在预览')
    await closedMenu(menuPanel(directMenuKey))
    await menuStatus('预览已开启')
    await restored.executeJavaScript(`(() => {
      const panel=document.querySelector('${menuPanel(directMenuKey)}')
      panel.replaceWith(panel.cloneNode(true))
    })()`)
    await showMenu(directMenuKey)
    await menuOutline(menuPanel(directMenuKey), /rgb\(229, 234, 243\)|#e5eaf3/)
    await menuStatus('正在预览')
    await closedMenu(menuPanel(directMenuKey))
    await savePathsReady()
    await press('save-target')
    const directPopup = await until(
      async () => {
        const { targets } = await listing()
        return targets.find((item: Input) => item.fingerprint.target.popup)
      },
      9500,
      '关闭的纵向滚动面板未能直接保存',
    )
    assert.equal(directPopup.fingerprint.target.popup.relation, 'container')
    assert.equal((await api('/targets/' + directPopup.id)).snapshot.expected.length, 1)

    const queuedMenuKey = tallPanels[1].key
    await pickTallPanel(queuedMenuKey)
    await restored.executeJavaScript(`(() => {
      const trigger=document.querySelector('${menuTrigger(queuedMenuKey)}')
      trigger.replaceWith(trigger.cloneNode(true))
    })()`)
    // 模拟面板收起期间前端重渲染用同构节点替换了触发按钮：二次核验必须拒绝陈旧悬浮证据。
    await run(`document.querySelector('[data-testid="confirm-target"]')?.click()`)
    await until(() =>
      run(
        `/重新(?:悬停|展开)|无法核验/.test(document.querySelector('.cap-state')?.textContent) || undefined`,
      ),
    )
    assert.equal(
      (await listing()).targets.filter((item: Input) => item.fingerprint.target.popup).length,
      1,
    )
    await pickTallPanel(queuedMenuKey, 'repick')
    await press('confirm-target')

    for (const index of [0, 1]) {
      await startMenuPicker('pick')
      const key = String(index)
      const panel = menuPanel(key)
      await showMenu(key)
      if (index === 0) {
        await click({ wc: restored }, panel)
      } else {
        await restored.debugger.sendCommand('Input.dispatchKeyEvent', {
          type: 'rawKeyDown',
          key: 'F8',
          code: 'F8',
          windowsVirtualKeyCode: 119,
        })
      }
      await closedMenu(panel)
      assert.match(await proof(), /展开时|悬浮/)

      if (index === 0) {
        let usedOpening = false
        try {
          globalThis.fetch = async (resource, init) => {
            if (!String(resource).endsWith('/api/v1/analyze')) return originalFetch(resource, init)
            const input = JSON.parse(String(init?.body))
            assert.ok(input.selection?.id && input.selection.name.includes('投稿'))
            assert.ok(input.elements.some((item: Input) => item.id === input.selection.id))
            usedOpening = true
            return Response.json({
              status: 'found',
              action: 'replace',
              groups: [{ name: '投稿面板', ids: [input.selection.id] }],
              source: 'fixture',
              reason: '调整这次采集的悬浮面板。',
              mask: 'blur',
            })
          }
          await ask('把刚采集的投稿面板改成模糊')
          await until(async () => (await selectedMask()) === '模糊' || undefined)
          assert.ok(usedOpening)
        } finally {
          globalThis.fetch = originalFetch
        }
      }
      await press('confirm-target')
    }
    await press('open-collection')
    const popupRows = await run(
      `[...document.querySelectorAll('[data-testid="collection-item"]')].map(el=>el.innerText)`,
    )
    assert.equal(popupRows.length, 3)
    for (const row of popupRows) assert.match(row, /展开时已核验|面板已收起/)
    await press('collection-all')
    await press('collection-save')
    const popups = await until(
      async () => {
        const { targets } = await listing()
        const saved = targets.filter(
          (item: Input) => item.id !== directPopup.id && item.fingerprint.target.popup,
        )
        return saved.length === 3 ? saved : undefined
      },
      9500,
      '三个互斥面板关闭后未能一起保存',
    )
    for (const popup of popups) {
      const saved = await api('/targets/' + popup.id)
      assert.equal(saved.snapshot.expected.length, 1)
    }
    const state = await listing()
    const popupRule = state.rules.find((rule: Input) => rule.id === popups[0].ruleId)
    if (!state.policies.find((policy: Input) => policy.id === popupRule.policyId)?.enabled) {
      await studio.dispatch('api', {
        method: 'PATCH',
        path: '/policies/' + popupRule.policyId,
        body: { enabled: true },
      })
    }
    await move('#workbench-menu-trigger-0')
    await hit(popups.find((popup: Input) => popup.mask === 'blur').id)
    await click({ wc: restored }, '#workbench-menu-option-0')
    assert.equal(await restored.executeJavaScript('window.menuClicks'), 0)
    await click({ wc: restored }, '#workbench-menu-trigger-0')
    assert.equal(await restored.executeJavaScript('window.triggerClicks'), 1)
    console.log('悬浮采集：滚动面板高亮、收起后直接和批量保存、触发器换新拒绝、重开预览通过')

    await press('collection-back')
    const guardedKey = 'guarded'
    const guardedTrigger = menuTrigger(guardedKey)
    const guardedPanel = menuPanel(guardedKey)
    const guardedOption = '#fixture-guarded-option'
    await restored.executeJavaScript(`(() => {
      document.body.insertAdjacentHTML('afterbegin', ${JSON.stringify(`<div id="fixture-guarded-owner">
        <style>
          #fixture-guarded-owner { position:relative; width:max-content; height:34px }
          ${guardedTrigger} { height:34px }
          ${guardedPanel} { display:none; position:absolute; top:100%; left:0; width:168px;
            height:114px; padding:10px; box-sizing:border-box; background:white; z-index:40 }
          #fixture-guarded-owner[data-hover]:hover ${guardedPanel} { display:block }
          ${guardedPanel} strong { display:block; line-height:26px }
        </style>
        <button id="${guardedTrigger.slice(1)}" aria-controls="${guardedPanel.slice(1)}">写作工具</button>
        <div id="${guardedPanel.slice(1)}" aria-label="写作工具面板">
          <strong>写作工具目录</strong>
          <button id="${guardedOption.slice(1)}">打开草稿</button>
        </div>
      </div>`)});
      scrollTo(0,0)
      window.guardedTriggerClicks=0
      window.guardedPanelClicks=0
      document.querySelector('${guardedTrigger}').onclick=()=>++window.guardedTriggerClicks
      document.querySelector('${guardedOption}').onclick=()=>++window.guardedPanelClicks
    })()`)
    const existingTargets = new Set((await listing()).targets.map((item: Input) => item.id))
    await startMenuPicker('pick')
    await click({ wc: restored }, guardedTrigger)
    await savePathsReady()
    await press('save-target')
    const triggerGuard = await until(
      async () => {
        const { targets } = await listing()
        return targets.find((item: Input) => !existingTargets.has(item.id))
      },
      9500,
      '触发按钮未保存为独立目标',
    )
    assert.equal(triggerGuard.fingerprint.target.popup, undefined)
    const triggerState = await listing()
    const triggerRule = triggerState.rules.find((rule: Input) => rule.id === triggerGuard.ruleId)
    assert.ok(triggerRule)
    if (
      !triggerState.policies.find((policy: Input) => policy.id === triggerRule.policyId)?.enabled
    ) {
      await studio.dispatch('api', {
        method: 'PATCH',
        path: '/policies/' + triggerRule.policyId,
        body: { enabled: true },
      })
    }
    await hit(triggerGuard.id)
    await menuOutline(guardedTrigger, /rgb\(229, 234, 243\)|#e5eaf3/)
    await click({ wc: restored }, guardedTrigger)
    assert.equal(await restored.executeJavaScript('window.guardedTriggerClicks'), 0)
    await restored.executeJavaScript(
      "document.querySelector('#fixture-guarded-owner').dataset.hover=''",
    )
    await closedMenu(guardedPanel)

    await startMenuPicker('pick')
    await showMenu(guardedKey)
    const guardedHeading = guardedPanel + ' strong'
    await move(guardedHeading)
    await menuOutline(guardedPanel, /rgb\(7, 87, 255\)|#0757ff/)
    await click({ wc: restored }, guardedHeading)
    await menuOutline(guardedPanel, /rgb\(239, 73, 0\)|#ef4900/)
    await menuStatus('已高亮所选悬浮范围')
    await closedMenu(guardedPanel)
    await menuStatus('面板已收起')
    await savePathsReady()
    await press('save-target')
    const guardedPopup = await until(
      async () => {
        const { targets } = await listing()
        return targets.find(
          (item: Input) => item.id !== triggerGuard.id && !existingTargets.has(item.id),
        )
      },
      9500,
      '触发按钮已屏蔽的面板收起后未能独立保存',
    )
    assert.equal(guardedPopup.fingerprint.target.popup.relation, 'idref')
    assert.equal((await api('/targets/' + guardedPopup.id)).snapshot.expected.length, 1)
    const guardedState = await listing()
    assert.deepEqual(
      guardedState.targets.find((item: Input) => item.id === triggerGuard.id),
      triggerGuard,
    )

    await showMenu(guardedKey)
    await hit(guardedPopup.id)
    await hit(triggerGuard.id)
    await click({ wc: restored }, guardedOption)
    await click({ wc: restored }, guardedTrigger)
    assert.equal(await restored.executeJavaScript('window.guardedPanelClicks'), 0)
    assert.equal(await restored.executeJavaScript('window.guardedTriggerClicks'), 0)
    console.log('悬浮采集：触发按钮已有生效屏蔽，仍可独立选中并保存面板，原规则保持生效')

    // ── 阶段 6：模拟工作台已挂载期间服务端吊销会话（401），验证立即清理视图与退回登录态 ──
    try {
      globalThis.fetch = async () => Response.json({ code: 'LOGIN_REQUIRED' }, { status: 401 })
      await assert.rejects(studio.dispatch('api', { path: '/workspace' }), /登录已失效/)
      await until(
        async () =>
          await run("document.querySelector('[data-testid=login-name]')?.offsetWidth||undefined"),
      )
      assert.equal(win.contentView.children.length, 0)
      assert.equal(await studio.dispatch('account.current', {}), null)
      await studio.dispatch('view.bounds', { visible: false })
      await assert.rejects(studio.dispatch('view.bounds', { visible: true }), /请先登录/)
      await assert.rejects(studio.dispatch('api', { path: '/workspace' }), /请先登录/)
    } finally {
      globalThis.fetch = originalFetch
    }
    console.log('昵称登录、退出、跨账号拒绝、网站存储隔离通过')
    console.log('错误网址未写入草稿，本地验证已核对')
    console.log('当前目标直接保存、清单保留、整组保存及逐个快照核验通过')
    console.log('无点选对话、修改、撤销重做和模拟模型通过')
    console.log('真实 IPC：点选、AI、默认停用、即时生效、快照和策略生效通过')
  } catch (error) {
    console.error((await run('document.body.innerText')).slice(-900))
    await shot('failure')
    throw error
  } finally {
    win.destroy()
    handshake.close()
    site.close()
  }
}
