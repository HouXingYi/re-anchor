/**
 * 本文件职责：
 * Bilibili 公开页面实时采集端到端验收脚本（需在 Electron 环境下显式触发，如 `pnpm check:bilibili`）。
 *
 * 在本地验证/回归测试中的作用：
 * 属于可选外部联调验证脚本，不纳入默认单元测试，常规测试下不写策略也不访问外部模型；
 * 在启用隔离测试环境（`RA_ALLOW_TEST_DATA=1`）与外部 Kimi 服务后，
 * 驱动桌面端 `Studio` 加载 Bilibili 首页/播放页/番剧页，逐条提交 `capture.assist` 意图，
 * 并在页面内注入基于 `@re-anchor/matcher` 的独立校验器比对真实命中的 DOM 节点与几何盒模型。
 */
const { app, WebContentsView } = require('electron')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { buildSync } = require('esbuild')
const { api, sleep, until } = require('../../re-anchor-desktop/dist/shared/common')
const { startHandshake } = require('../../re-anchor-desktop/dist/browser/handshake')
const { Studio } = require('../../re-anchor-desktop/dist/app/studio')
const { account } = require('../../re-anchor-desktop/dist/app/account')
const cases = require('./bilibili.cases.json')

// Bilibili 验收用例对应的三大公开页面入口映射。
const urls = {
  home: 'https://www.bilibili.com/',
  play: 'https://www.bilibili.com/video/BV1cFCszaEXD/',
  anime: 'https://www.bilibili.com/anime/',
}

// 使用独立临时 userData 目录运行 Electron，并禁止遮挡窗口降频以保证页面渲染稳定。
app.setPath('userData', mkdtempSync(join(tmpdir(), 'ra-bilibili-')))
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('lang', 'zh-CN')

// 实时打包注入到客体页面内运行的独立校验器脚本（全局变量名 `checker`）。
// 该代码仅在外部模型返回结果后执行，标准预期选择器绝不会发送给模型。
const verifier = buildSync({
  stdin: {
    resolveDir: __dirname,
    contents: `
  import { compile, createDOMAdapter } from '@re-anchor/matcher'
  export function verify(fps, expected) {
    const adapter = createDOMAdapter(document)
    const actual = fps.flatMap(fp => adapter.query(compile(fp),'verify').targets.map(t=>adapter.resolve(t)))
    const visible = css => Array.from(document.querySelectorAll(css)).filter(el => el.getBoundingClientRect().width)
    if (['grid','row','col','corner'].includes(expected)) {
      const grid = visible('.recommended-swipe ~ .feed-card').slice(0,6)
      const truth = {grid, row:grid.slice(3), col:[grid[1],grid[4]], corner:[grid[5]]}[expected]
      return grid.length === 6 && fps.length === 1 && !!fps[0].target.layoutGroup &&
        actual.length === truth.length && truth.every(el=>actual.includes(el))
    }
    const sameBox = (a,b) => {
      if (!a.contains(b) && !b.contains(a)) return false
      const r=a.getBoundingClientRect(), s=b.getBoundingClientRect()
      return ['x','y','width','height'].every(k=>Math.abs(r[k]-s[k]) < 3)
    }
    const groups = [expected].flat().map(visible)
    return actual.length === groups.length && groups.every(group => {
      const i = actual.findIndex(node=>group.some(el=>sameBox(node,el)))
      if (i < 0) return false
      actual.splice(i,1)
      return true
    })
  }`,
  },
  bundle: true,
  platform: 'browser',
  format: 'iife',
  globalName: 'checker',
  write: false,
}).outputFiles[0].text

/**
 * 执行单条 Bilibili 实时采集用例并校验模型返回的指纹集合是否符合预期。
 *
 * @param studio - 桌面端 `Studio` 实例，负责分发 `capture.assist` 指令。
 * @param page - 当前托管 Bilibili 页面的桌面端页面控制器。
 * @param spec - 来自 `bilibili.cases.json` 的用例定义（编号、自然语言意图与预期结果/选择器）。
 * @returns 该用例是否通过全部校验（状态、预览匹配及页面内真实节点比对）。
 */
async function verify(studio, page, { id, intent, expected }) {
  const guest = page.wc
  let hover
  try {
    if (id === 'full') {
      // 持续在播放器底部控制条附近轻移鼠标，保持自动隐藏的全屏按钮在浏览器校验前始终可见。
      const point = await guest.executeJavaScript(`(()=>{
        const r=document.querySelector('video')?.getBoundingClientRect()
        if(!r) return null
        return {x:Math.floor(r.x+r.width*.72),y:Math.floor(r.bottom-55)}
      })()`)
      if (!point) throw Error('页面未展示播放器')
      let dx = 0
      hover = setInterval(
        () => guest.sendInputEvent({ type: 'mouseMove', x: point.x + (dx++ % 16), y: point.y }),
        260,
      )
      await sleep(1300)
    }
    const res = await studio.dispatch('capture.assist', {
      intent,
      url: guest.getURL(),
      history: [],
    })
    if (res.source !== 'external') throw Error('未获得外部模型回答')
    const { picks, status, choices, unresolved } = res
    // 拒答/排除类用例要求无选中项且状态为 `clarify` 或 `absent`。
    if (expected === 'reject' || expected === 'exclude')
      return !picks.length && ['clarify', 'absent'].includes(status)
    // 澄清类用例要求状态为 `clarify`、至少提供 2 个候选项且未直接选定目标。
    if (expected === 'clarify') return status === 'clarify' && choices?.length >= 2 && !picks.length
    if (status !== 'found' || !picks.length || unresolved.length) return false
    const fingerprints = picks.map((p) => p.fingerprint)
    // 先走扩展侧 `matcher.previewGroup` 确认所有指纹在真实浏览器扩展通道下均可命中。
    const { results } = await page.command('matcher.previewGroup', { fingerprints })
    if (results.length !== fingerprints.length || results.some((r) => r.decision !== 'matched'))
      return false
    // 最后在客体页面内执行独立打包的 `checker.verify`，比对真实 DOM 节点或几何包围盒。
    const args = JSON.stringify([fingerprints, expected])
    return await guest.executeJavaScript(
      '(()=>{' + verifier + ';return checker.verify(...' + args + ')})()',
    )
  } finally {
    clearInterval(hover)
  }
}

/**
 * 验收脚本主流程：校验隔离环境与外部模型能力、隐式启动桌面工作台、按页面分组导航并逐例执行验证。
 *
 * @returns 全部用例通过返回退出码 `0`，存在失败用例返回 `1`。
 */
async function main() {
  const ids = process.argv.slice(2)
  if (ids.some((id) => !cases.some((c) => c.id === id))) throw Error('未知用例编号')
  const selected = cases.filter((c) => !ids.length || ids.includes(c.id))
  if (process.env.RA_ALLOW_TEST_DATA !== '1') throw Error('需要隔离测试环境')
  await account('account.login', '采集验收', () => {})
  if ((await api('/capabilities')).mode !== 'external')
    throw Error('需要隔离的测试工作台和外部 Kimi 服务')
  console.log('将向 Kimi 提交公开页面截图和候选元素，用例数', selected.length)

  // 启动握手服务与全尺寸透明非激活窗口，避免验收期间干扰本机前台焦点。
  const handshake = await startHandshake()
  const studio = new Studio(handshake.origin, true)
  const { win } = studio
  win.setContentSize(1920, 986)
  win.setSkipTaskbar(true)
  win.setOpacity(0)
  win.setIgnoreMouseEvents(true)
  win.showInactive()
  await studio.start()

  // 在工作台起始地址栏填写首个目标页面地址并提交打开嵌入式浏览视图。
  await until(() =>
    win.webContents.executeJavaScript(
      "document.querySelector('#start-address')?.offsetWidth || undefined",
    ),
  )
  const section = selected[0]?.page
  const initial = urls[section]
  await win.webContents.executeJavaScript(
    `(() => {
      const input = document.querySelector('#start-address')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(initial)})
      input.dispatchEvent(new Event('input', {bubbles:true}))
    })()`,
  )
  await until(() =>
    win.webContents.executeJavaScript(`(() => {
    const submit = document.querySelector('.start-address button[type=submit]')
    if (submit && !submit.disabled) { submit.click(); return true }
  })()`),
  )

  // 等待客体 WebContentsView 创建并完成初始 Bilibili 页面加载，同时保持静音。
  const view = await until(() => win.contentView.children.find((c) => c instanceof WebContentsView))
  const guest = view.webContents
  guest.setAudioMuted(true)
  await until(
    () =>
      (guest.getURL().startsWith('https://www.bilibili.com/') && !guest.isLoading()) || undefined,
  )
  const page = studio.pages.current()
  const failures = []

  // 按页面分组依次导航，减少跨页跳转等待；每个用例结束后清理预览高亮状态。
  for (const [section, url] of Object.entries(urls)) {
    const group = selected.filter((c) => c.page === section)
    if (!group.length) continue
    await page.navigate(url)
    await sleep(4200)
    if (section === 'anime') {
      // 番剧页需先滚动到热播榜单区域以触发首屏以下模块渲染。
      await guest.executeJavaScript(
        "document.querySelector('#home_v3_module_page_switch')?.scrollIntoView({block:'center'})",
      )
      await sleep(1200)
    }
    for (const c of group) {
      let ok = false
      try {
        ok = await verify(studio, page, c)
      } catch (e) {
        console.error(c.id, e.message.slice(0, 150))
      }
      if (!ok) failures.push(c.id)
      console.log(ok ? 'PASS' : 'FAIL', c.id, c.intent)
      await page.command('matcher.clear', {})
    }
  }
  console.log(
    '符合预期',
    selected.length - failures.length,
    '/',
    selected.length,
    '需复核',
    failures,
  )
  return failures.length ? 1 : 0
}

// 等待 Electron 就绪后执行验收主流程，并按结果退出进程。
app
  .whenReady()
  .then(main)
  .then(
    (code) => app.exit(code),
    (error) => {
      console.error(error.message)
      app.exit(1)
    },
  )
