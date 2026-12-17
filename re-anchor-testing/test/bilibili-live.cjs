// Opt-in external verification only. No policy writes or model requests during normal tests.
const { app, WebContentsView } = require('electron')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { buildSync } = require('esbuild')
const { api, sleep, until } = require('../../re-anchor-desktop/dist/common')
const { startHandshake } = require('../../re-anchor-desktop/dist/handshake')
const { Studio } = require('../../re-anchor-desktop/dist/studio')
const { account } = require('../../re-anchor-desktop/dist/account')
const cases = require('./bilibili.cases.json')

const urls = {
  home: 'https://www.bilibili.com/',
  play: 'https://www.bilibili.com/video/BV1cFCszaEXD/',
  anime: 'https://www.bilibili.com/anime/',
}

app.setPath('userData', mkdtempSync(join(tmpdir(), 'ra-bilibili-')))
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('lang', 'zh-CN')

// This code runs only after the model has replied. The expected selectors are never sent to it.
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

async function verify(studio, page, { id, intent, expected }) {
  const guest = page.wc
  let hover
  try {
    if (id === 'full') {
      // Keep auto-hiding controls visible until the browser has verified the model's selection.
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
    if (expected === 'reject' || expected === 'exclude')
      return !picks.length && ['clarify', 'absent'].includes(status)
    if (expected === 'clarify') return status === 'clarify' && choices?.length >= 2 && !picks.length
    if (status !== 'found' || !picks.length || unresolved.length) return false
    const fingerprints = picks.map((p) => p.fingerprint)
    const { results } = await page.command('matcher.previewGroup', { fingerprints })
    if (results.length !== fingerprints.length || results.some((r) => r.decision !== 'matched'))
      return false
    const args = JSON.stringify([fingerprints, expected])
    return await guest.executeJavaScript(
      '(()=>{' + verifier + ';return checker.verify(...' + args + ')})()',
    )
  } finally {
    clearInterval(hover)
  }
}

async function main() {
  const ids = process.argv.slice(2)
  if (ids.some((id) => !cases.some((c) => c.id === id))) throw Error('未知用例编号')
  const selected = cases.filter((c) => !ids.length || ids.includes(c.id))
  if (process.env.RA_ALLOW_TEST_DATA !== '1') throw Error('需要隔离测试环境')
  await account('account.login', '采集验收', () => {})
  if ((await api('/capabilities')).mode !== 'external')
    throw Error('需要隔离的测试工作台和外部 Kimi 服务')
  console.log('将向 Kimi 提交公开页面截图和候选元素，用例数', selected.length)
  const handshake = await startHandshake()
  const studio = new Studio(handshake.origin, true)
  const { win } = studio
  win.setContentSize(1920, 986)
  win.setSkipTaskbar(true)
  win.setOpacity(0)
  win.setIgnoreMouseEvents(true)
  win.showInactive()
  await studio.start()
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
  const view = await until(() => win.contentView.children.find((c) => c instanceof WebContentsView))
  const guest = view.webContents
  guest.setAudioMuted(true)
  await until(
    () =>
      (guest.getURL().startsWith('https://www.bilibili.com/') && !guest.isLoading()) || undefined,
  )
  const page = studio.pages.current()
  const failures = []
  for (const [section, url] of Object.entries(urls)) {
    const group = selected.filter((c) => c.page === section)
    if (!group.length) continue
    await page.navigate(url)
    await sleep(4200)
    if (section === 'anime') {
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
