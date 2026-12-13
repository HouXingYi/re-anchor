// Synthetic fixture only. No credentials, remote traffic, or product SDK.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const { buildSync } = require('esbuild')

const bundle = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import { finder } from '@medv/finder'
      import { computeAccessibleName, getRole } from 'dom-accessibility-api'
      window.probeCandidate = (root, node) => ({
        css: finder(node, {root, attr: () => false, idName: () => false, timeoutMs: 50}),
        role: getRole(node),
        name: computeAccessibleName(node)
      })
    `,
  },
  bundle: true,
  write: false,
  format: 'iife',
}).outputFiles[0].text

const pages = {
  'https://shop.test/': '<iframe id="list" src="https://list.test/" width="600" height="450"></iframe>',
  'https://list.test/': '<iframe id="detail" src="https://detail.test/" width="500" height="350"></iframe>',
  'https://detail.test/': `<main></main><script>
    const root = document.querySelector('main').attachShadow({mode: 'open'})
    const button = '<button class="edit" aria-label="编辑">✎</button>'
    root.innerHTML = '<section><aside data-key="address">' + button + '</aside><div></div></section>'
    window.render = keys => {
      root.querySelector('div').innerHTML = keys.map(key =>
        '<article class="product-row" data-key="' + key + '">' + button + '</article>').join('')
    }
    window.render(['A','B','C'])
    window.calls = []
    root.addEventListener('click', event => window.calls.push(event.target.parentElement.dataset.key))
  </script>`,
}

async function main() {
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    await page.route('**/*', route => {
      const body = pages[route.request().url()]
      return body ? route.fulfill({contentType: 'text/html; charset=utf-8', body}) : route.abort()
    })
    await page.goto('https://shop.test/')
    const detail = page.frameLocator('#list').frameLocator('#detail')
    const scope = detail.locator('section')
    const edit = detail.getByRole('button', {name: '编辑', exact: true})
    const target = key => detail.locator('[data-key="' + key + '"]').getByRole('button')
    const keysFor = locator => locator.evaluateAll(nodes => nodes.map(n => n.parentElement.dataset.key))
    const productButtons = detail.locator('.product-row button.edit')
    assert.equal(await edit.count(), 4)
    await page.frame({url: 'https://detail.test/'}).addScriptTag({ content: bundle })
    const first = await target('A').evaluate(node => window.probeCandidate(node.closest('section'), node))
    assert.equal(first.role, 'button')
    assert.equal(first.name, '编辑')
    const selected = () => scope.evaluate((root, css) =>
      [...root.querySelectorAll(css)].map(n => n.parentElement.dataset.key), first.css)
    assert.deepEqual(await selected(), ['A'])
    assert.deepEqual(await keysFor(productButtons), ['A','B','C'])

    // Independent truth. A count-only check would accept this deliberately wrong CSS.
    const expected = ['A','B','C']
    const wrong = await keysFor(detail.locator('aside button, article:nth-child(-n+2) button'))
    assert.equal(wrong.length, expected.length)
    const extra = wrong.filter(key => !expected.includes(key))
    const missing = expected.filter(key => !wrong.includes(key))
    assert.deepEqual(extra, ['address'])
    assert.deepEqual(missing, ['C'])

    await scope.evaluate(() => window.render(['C','B','A','D']))
    const afterReorder = await selected()
    assert.deepEqual(afterReorder, ['C'])
    assert.deepEqual(await keysFor(productButtons), ['C','B','A','D'])
    await target('A').click()
    await target('address').press('Enter')
    const calls = await scope.evaluate(() => window.calls)
    assert.deepEqual(calls, ['A','address'])
    console.log(JSON.stringify({chromium:browser.version(), first, afterReorder, wrong, extra, missing, calls}))
  } finally {
    await browser.close()
  }
}

main().catch(err => { console.error(err); process.exitCode = 1 })
