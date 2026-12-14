import { build } from 'esbuild'
import { copyFile, mkdir } from 'node:fs/promises'

await mkdir('dist', { recursive: true })
await build({
  entryPoints: ['src/relay.ts', 'src/worker.ts', 'src/content.ts'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome118',
  outdir: 'dist',
  minify: false,
  legalComments: 'eof',
})
for (const asset of ['manifest.json', 'relay.html']) await copyFile('src/' + asset, 'dist/' + asset)
