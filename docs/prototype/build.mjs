// Rebuild the same React workbench as a self-contained, offline demonstration.
import { readFile, writeFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const dir = dirname(fileURLToPath(import.meta.url))
const web = resolve(dir, '../../re-anchor-web')
const require = createRequire(join(web, 'package.json'))
const { build } = createRequire(require.resolve('vite'))('esbuild')
const result = await build({
  absWorkingDir: web,
  entryPoints: ['src/main.tsx'],
  outfile: 'offline.js',
  bundle: true,
  write: false,
  minify: true,
  metafile: true,
  treeShaking: true,
  target: 'es2022',
  legalComments: 'inline',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const content = (ext) => result.outputFiles.find((item) => item.path.endsWith(ext)).text
const css = content('.css') + '\n' + (await readFile(join(dir, 'demo.css'), 'utf8'))
const icon =
  'data:image/png;base64,' + (await readFile(join(web, 'public/re-anchor.png'))).toString('base64')
const app = content('.js').replaceAll('./re-anchor.png', icon)
const samples=resolve(dir,'../../re-anchor-testing/src/blind')
const answers=require(join(samples,'responses.json'))
const cases=['video','orders','mixed'].flatMap(page=>require(join(samples,page+'.cjs'))).map(spec=>({...spec,archive:answers[spec.id]}))
const host=(await readFile(join(dir, 'demo.js'), 'utf8')).replace('/* inline-blind */ []',()=>JSON.stringify(cases))
const js = (host + '\n;' + app).replaceAll(/<\/script/gi, '<\\/script')
const page = [
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">",
  '<title>Re:Anchor · 访问策略交互原型</title><style>',
  css,
  '</style></head>',
  '<body><div id="root"></div><script>',
  js,
  '</script></body></html>',
].join('')
const tidy = (text) => text.replace(/[ \t]+\r?$/gm, '').trimEnd() + '\n'
await writeFile(join(dir, 'index.html'), tidy(page))
const roots = new Set()
for (const filename of Object.keys(result.metafile.inputs)) {
  const parts = filename.split(/[\\/]/)
  const i = parts.lastIndexOf('node_modules')
  if (i < 0) continue
  roots.add(parts.slice(0, i + (parts[i + 1].startsWith('@') ? 3 : 2)).join('/'))
}
const notices = ['Third-party notices for index.html']
for (const folder of [...roots].sort()) {
  const root = resolve(web, folder)
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const docs = (await readdir(root)).filter((file) =>
    /^(license|licence|notice|copying)(\..+)?$/i.test(file),
  )
  const terms = await Promise.all(docs.sort().map((name) => readFile(join(root, name), 'utf8')))
  notices.push(
    [pkg.name + ' ' + pkg.version + ' (' + (pkg.license || 'see notices') + ')', ...terms].join(
      '\n',
    ),
  )
}
await writeFile(join(dir, 'third-party-licenses.txt'), tidy(notices.join('\n\n')))
