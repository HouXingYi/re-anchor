import assert = require('node:assert/strict')
import { WebContentsView } from 'electron'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { api, root, sleep, until } from './common'
import { startFixtures } from './lab'
import { click } from './smoke'
import { Studio } from './studio'

// Exercise the compiled Web UI and its actual preload. Only for the disposable local fixture stack.
export async function workbenchTest() {
  assert.equal(process.env.RA_ALLOW_TEST_DATA, '1')
  assert.equal((await api('/capabilities')).mode, 'fixture')
  const origin = await startFixtures(0)
  const studio = new Studio(origin.origin, true)
  const wc = studio.win.webContents
  const read = () => wc.executeJavaScript('document.body.innerText') as Promise<string>
  const find = (text: string, selector = 'button', ms = 8000) =>
    until(
      async () => {
        const clicked = await wc.executeJavaScript(`(()=>{
      const b=[...document.querySelectorAll(${JSON.stringify(selector)})].find(node=>
        node.offsetWidth&&!node.disabled&&!node.querySelector("input:disabled")&&node.textContent.replace(/\\s/g,'').includes(${JSON.stringify(text.replace(/\s/g, ''))}))
      if(!b)return false
      b.click()
      return true
    })()`)
        if (clicked) return true
      },
      ms,
      '无法点击 ' + text,
    )
  const waitText = (text: string, ms = 12000) =>
    until(async () => (await read()).includes(text) || undefined, ms, '未显示 ' + text)
  const save = async (name: string) => {
    await sleep(280)
    mkdirSync(join(root, '.local'), { recursive: true })
    writeFileSync(join(root, '.local', name + '.png'), (await wc.capturePage()).toPNG())
  }
  try {
    await studio.start()
    await waitText('开始录制')
    const page = await until(
      () =>
        studio.win.contentView.children.find((c) => c instanceof WebContentsView) as
          | WebContentsView
          | undefined,
    )
    const guest = page.webContents
    assert.equal(new URL(guest.getURL()).origin, origin.origin)
    assert.equal(await guest.executeJavaScript('typeof window.reAnchor'), 'undefined')
    await save('capture')
    await find('开始录制')
    await waitText('取消录制')
    for (const action of ['pending', 'store', 'page2', 'more', 'details', 'package', 'expand']) {
      const selector =
        '[data-act="' + action + '"]' + (action === 'more' ? '[data-order-id$="1042"]' : '')
      await click({ wc: guest }, selector)
      await sleep(100)
    }
    await waitText('7 步')
    await find('点选目标')
    await waitText('取消点选')
    await guest.executeJavaScript(
      "document.querySelector('.item-edit').scrollIntoView({block:'center'})",
    )
    await click({ wc: guest }, '.item-edit')
    await find('整组，含新增')
    await find('确认意图')
    await find('确认保存指纹')
    await waitText('我已核对高亮的 3 个对象')
    await find('我已核对高亮', 'label')
    await find('确认发布V1')
    await waitText('已保存至指纹库')
    await find('回放与自愈')
    await find('手动复验')
    await find('我已核对操作', 'label')
    await find('授权并开始')
    await waitText('已通过', 22000)
    await save('replay')
    await find('浏览与采集')
    await find('体验屏蔽')
    await waitText('关闭屏蔽')
    await click({ wc: guest }, '.item-edit')
    assert.equal(await guest.executeJavaScript('document.body.dataset.callbacks'), undefined)
    await find('关闭屏蔽')
    await waitText('体验屏蔽')
    await guest.executeJavaScript("localStorage.setItem('fixtureVersion','redesign')")
    await find('回放与自愈')
    await find('手动复验')
    await find('我已核对操作', 'label')
    await find('授权并开始')
    await find('已核实页面就绪', 'label', 20000)
    await waitText('本页结构候选')
    await find('分析本地候选')
    await waitText('继续分析')
    await find('本页结构候选', 'button.candidate')
    await find('高亮预览')
    await find('提交待验证')
    await find('授权验证')
    await find('我已核对操作', 'label')
    await find('授权并开始')
    await find('审核新版本', 'button', 20000)
    await find('已核对差异', 'label')
    await find('确认发布新版本')
    await waitText('已发布新版本')
    await find('测试用例集')
    await find('运行当前用例')
    await waitText('1 通过')
    await find('批量运行')
    await waitText('10 通过 · 2 未通过', 30000)
    assert.ok(!(await read()).includes('历史未完整保存'))
    const suites = await api('/suites')
    assert.ok(suites.length >= 2)
    await save('suite')
    await find('现场快照', 'button, label')
    await waitText('核对基准指纹')
    await find('运行当前用例')
    await waitText('1 通过')
    assert.ok(!(await read()).includes('历史未完整保存'))
    console.log('工作台通过真实 IPC 完成录制、点选、意图确认、预览、发布、授权回放与用例执行')
  } catch (e) {
    console.log((await read()).slice(-1100))
    await save('ui-failure')
    throw e
  } finally {
    studio.win.destroy()
    origin.close()
  }
}
