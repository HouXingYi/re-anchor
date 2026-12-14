import { build } from 'esbuild'
await Promise.all([
  build({
    entryPoints: ['src/index.ts'],
    loader: { '.css': 'text' },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    outfile: 'dist/index.cjs',
  }),
  build({
    entryPoints: ['src/fixture.ts', 'src/runner.ts'],
    platform: 'browser',
    format: 'iife',
    bundle: true,
    outdir: 'dist',
  }),
])
