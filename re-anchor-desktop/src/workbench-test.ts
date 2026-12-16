import assert = require('node:assert/strict')
import { WebContentsView } from 'electron'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { api, root, sleep, until, type Input } from './common'
import { startFixtures, runLab } from './lab'
import { click } from './smoke'
import { Studio } from './studio'
import { Page } from './browser'

export async function workbenchTest() {
  assert.equal(process.env.RA_ALLOW_TEST_DATA, '1')
  const site = await startFixtures(0)
  const studio = new Studio(site.origin, true)
  const win = studio.win,
    wc = win.webContents
  const run = (js: string) => wc.executeJavaScript(js)
  const shot = async (name: string) => {
    await sleep(240)
    writeFileSync(join(root, '.local', 'v5-' + name + '.png'), (await wc.capturePage()).toPNG())
  }
  const press = (id: string) =>
    until(
      async () =>
        await run(`(()=>{
    const el=document.querySelector('[data-testid="${id}"]')
    if(!el || el.disabled || el.getAttribute('aria-disabled')==='true' || !el.offsetWidth)return
    el.click()
    return true
  })()`),
      12000,
      '找不到可操作按钮 ' + id,
    )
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
    // Keep Chromium's compositor active for real screenshot capture, without taking focus.
    win.setSkipTaskbar(true)
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.showInactive()
    await studio.start()
    const login = async (name: string, start = 'start-fixture') => {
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
      await press(start)
      await until(
        async () =>
          await run("document.querySelector('[data-testid=pick]')?.offsetWidth||undefined"),
      )
    }
    const logout = async () => {
      await press('account-menu')
      await press('logout-confirm')
      await until(
        async () =>
          await run("document.querySelector('[data-testid=login-name]')?.offsetWidth||undefined"),
      )
      assert.equal(win.contentView.children.length, 0)
      assert.equal(await studio.dispatch('account.current', {}), null)
      await assert.rejects(studio.dispatch('ai.logs', {}), /请先登录/)
    }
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
    await press('bookmark-toggle')
    await until(
      async () =>
        await run(
          "document.querySelector('[data-testid=bookmark-toggle]')?.textContent?.includes('已收藏')||undefined",
        ),
    )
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
    const proof = () =>
      until(
        async () =>
          await run(`document.querySelector('[data-testid="proof"]')?.textContent || undefined`),
        9500,
        '没有看到本地验证结果',
      )
    await ask('屏蔽待发货和北岸直营店')
    assert.match(await proof(), /2 项/)
    const selectedMask = () =>
      run("document.querySelector('.cap-masks input:checked')?.closest('label')?.textContent")
    assert.equal(await selectedMask(), '遮罩')
    // Reproduce a model that claims success but mixes prose into the generated regex.
    const originalPattern = await run(`document.querySelector('[aria-label="完整网址正则"]').value`)
    const originalFetch = globalThis.fetch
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
        const trace = {
          mode: 'external',
          model: 'test-model',
          provider: 'test',
          attempted: true,
          httpStatus: 200,
          requestId: 'test-request-001',
          completionId: 'test-reply-001',
          inputTokens: 201,
          outputTokens: 102,
          elapsedMs: 20,
          content: JSON.stringify(reply),
        }
        return Response.json(reply, {
          headers: { 'x-ra-trace': Buffer.from(JSON.stringify(trace)).toString('base64url') },
        })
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
    const [denied, previous] = (await studio.dispatch('ai.logs', {})).records
    assert.equal(previous.modelCall.mode, 'fixture')
    assert.equal(previous.modelCall.attempted, false)
    assert.equal(previous.review.verdict, 'accepted')
    assert.equal(denied.review.verdict, 'rejected')
    assert.equal(denied.modelCall.inputTokens, 201)
    await press('ai-history')
    await until(
      async () =>
        await run(
          `document.querySelector('[data-testid="call-details"]')?.innerText.includes('test-request-001')||undefined`,
        ),
    )
    await shot('ai-log')
    await run(`document.querySelector('.ant-modal-close').click()`)
    await until(() => view.getVisible() || undefined)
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
    const env = (await api('/environments'))[0]
    const listing = () => api('/studio?envId=' + env.id)
    assert.equal((await listing()).targets.length, 0)
    // The first lookup goes stale before resolution. Require a fresh index and
    // only one undo entry. Two consecutive failures must stop without edits.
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
      await ask('屏蔽待发货和北岸直营店')
      assert.match(await proof(), /2 项/)
      assert.deepEqual(explorations, [false, true])
      assert.notEqual(lookups[0], lookups[1])
      await press('undo')
      await until(
        async () => await run("!document.querySelector('[data-testid=proof]')||undefined"),
      )
      await ask('屏蔽待发货和北岸直营店')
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
    await proof()
    assert.equal(await selectedMask(), '遮罩')
    await shot('confirm')
    // Preview is local to the draft. Its exit stays available in the collapsed view.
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
    await press('save-target')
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
    await until(
      async () => (await listing()).targets[0]?.hits || undefined,
      6500,
      '启用后没有命中事件',
    )
    await until(async () => (await targetState())?.trim() === '已开启' || undefined)
    await press('heal-target')
    await sleep(750)
    await press('start-heal')
    await until(
      async () =>
        await run(
          'document.querySelector(\'[data-testid="approve-heal"]\')?.disabled===false||undefined',
        ),
    )
    assert.equal((await listing()).targets[0].revision, 1)
    await shot('healing')
    await press('approve-heal')
    const item = await until(async () =>
      (await listing()).cases.find((c: Input) => c.source === 'healing'),
    )
    const current = await api('/targets/' + target.id)
    assert.equal(current.revision, 2)
    assert.equal(current.snapshot.expected.length, 1)
    const persisted = await runLab(site.origin, item)
    assert.ok(persisted.passed, JSON.stringify(persisted).slice(0, 360))
    const isolated = await runLab(site.origin, item, true)
    assert.ok(isolated.analysis?.source === 'fixture')
    await sleep(450)
    await go('测试实验室')
    await press('run-case')
    await sleep(850)
    await shot('testing')
    await press('run-all')
    const report = await until(
      async () => {
        const reports = await api('/reports?envId=' + env.id)
        return reports.find((value: Input) => value.results.length > 1)
      },
      32000,
      '批量回归报告没有保存',
    )
    assert.equal(report.results.filter((r: Input) => !r.passed).length, 2)
    assert.ok(report.results.find((r: Input) => r.id === item.id)?.passed)
    assert.equal((await listing()).targets[0].revision, 2)
    await shot('report')
    await press('blind')
    await press('blind-all')
    await until(
      async () => await run(`document.body.innerText.includes('通过 12 项')||undefined`),
      15000,
      '专项的本地归档校验失败',
    )
    console.log('12 个专项已验证，单独验证模拟模型')
    const test = await studio.dispatch('testing.blind', { id: 'v3', live: true })
    assert.equal(test.source, 'fixture')
    assert.ok(test.urlOK)
    console.log('开始核对静态样本标记')
    await studio.dispatch('snapshot.show', { snapshot: current.snapshot, mark: true })
    assert.deepEqual(await studio.dispatch('snapshot.marked', {}), current.snapshot.expected)
    await studio.dispatch('snapshot.hide', {})
    console.log('返回浏览与采集，检查失败留样')
    await go('浏览与采集')
    await ask('屏蔽这里没有的月球按钮')
    await press('sample-draft')
    const marker = await until(() => {
      const view = win.contentView.children.find((c) => c instanceof WebContentsView) as
        | WebContentsView
        | undefined
      if (view?.webContents.getURL() === site.origin + '/empty' && view.getVisible())
        return view.webContents
    })
    await sleep(250)
    await click({ wc: marker }, 'nav button:last-of-type')
    await press('save-marks')
    const standalone = await until(async () =>
      (await listing()).cases.find((c: Input) => c.source === 'snapshot'),
    )
    assert.equal((await api('/cases/' + standalone.id)).snapshot.expected.length, 1)
    assert.equal((await listing()).targets.length, 1)
    await ask('屏蔽重置和北岸直营店')
    assert.match(await proof(), /2 项/)
    await press('save-target')
    const batch = await until(
      async () => {
        const state = await listing()
        if (state.targets.length === 3)
          return state.targets.filter((t: Input) => t.id !== target.id)
      },
      9500,
      '多目标事务未保存',
    )
    for (const stored of batch) {
      const detail = await api('/targets/' + stored.id)
      assert.equal(detail.snapshot.expected.length, 1)
    }
    const { records } = await studio.dispatch('ai.logs', {})
    for (const operation of ['configure', 'repair', 'test', 'blind']) {
      assert.ok(
        records.some(
          (r: Input) => r.operation === operation && r.modelCall?.mode === 'fixture' && r.review,
        ),
      )
    }
    assert.equal(records.filter((r: Input) => r.operation === 'blind').length, 1)
    await guest.executeJavaScript("localStorage.setItem('account-test', 'private')")
    await logout()
    await login('StudioB')
    assert.equal((await api('/bookmarks')).total, 1)
    const secondGuest = (win.contentView.children[0] as WebContentsView).webContents
    await until(
      () => (secondGuest.getURL() === site.origin + '/' && !secondGuest.isLoading()) || undefined,
    )
    assert.equal(await secondGuest.executeJavaScript("localStorage.getItem('account-test')"), null)
    assert.equal((await studio.dispatch('ai.logs', {})).records.length, 0)
    assert.notEqual((await api('/environments'))[0].id, env.id)
    await assert.rejects(listing())
    await assert.rejects(api('/targets/' + target.id))
    await assert.rejects(studio.dispatch('environment.clear', { envId: env.id }))
    await assert.rejects(
      studio.dispatch('view.navigate', { envId: env.id, url: site.origin + '/' }),
    )
    await logout()
    await login('studioa', 'start-recent')
    assert.equal((await api('/bookmarks')).total, 2)
    assert.deepEqual(await studio.dispatch('account.current', {}), firstUser)
    assert.equal((await listing()).targets.length, 3)
    assert.equal((await studio.dispatch('ai.logs', {})).records.length, records.length)
    const restored = (win.contentView.children[0] as WebContentsView).webContents
    await until(
      () => (restored.getURL() === site.origin + '/' && !restored.isLoading()) || undefined,
    )
    assert.equal(
      await restored.executeJavaScript("localStorage.getItem('account-test')"),
      'private',
    )
    // Simulate a revoked server session while the workbench is already mounted.
    try {
      globalThis.fetch = async () => Response.json({ code: 'LOGIN_REQUIRED' }, { status: 401 })
      await assert.rejects(studio.dispatch('api', { path: '/environments' }), /登录已失效/)
      await until(
        async () =>
          await run("document.querySelector('[data-testid=login-name]')?.offsetWidth||undefined"),
      )
      assert.equal(win.contentView.children.length, 0)
      assert.equal(await studio.dispatch('account.current', {}), null)
      await studio.dispatch('view.bounds', { visible: false })
      await assert.rejects(studio.dispatch('view.bounds', { visible: true }), /请先登录/)
      await assert.rejects(studio.dispatch('api', { path: '/environments' }), /请先登录/)
    } finally {
      globalThis.fetch = originalFetch
    }
    console.log('昵称登录、退出、跨账号拒绝、网站存储和 AI 记录隔离通过')
    console.log('错误网址未写入草稿，调用记录和本地验证已核对')
    console.log('整组保存及逐个快照核验通过')
    console.log('无点选对话、修改、撤销重做、十二个归档样例、模拟模型及冻结标注通过')
    console.log('真实 IPC：点选、AI、默认停用、即时生效、人工覆盖及前后快照归档、单例与AI测试通过')
  } catch (error) {
    console.error((await run('document.body.innerText')).slice(-900))
    await shot('failure')
    throw error
  } finally {
    win.destroy()
    site.close()
  }
}
