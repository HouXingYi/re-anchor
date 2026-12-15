// Run with Electron so the PNGs use the same decoder and resizing as the window icon.
const { app, nativeImage } = require('electron')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { Data } = require('resedit')

function generate() {
  const original = nativeImage.createFromPath(join(__dirname, '../assets/re-anchor.png'))
  if (original.isEmpty()) throw Error('无法读取应用图标')
  const out = join(__dirname, '../../re-anchor-web/public')
  mkdirSync(out, { recursive: true })
  const file = new Data.IconFile()
  for (const size of [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]) {
    const png = original.resize({ width: size, height: size, quality: 'best' }).toPNG()
    if (size === 256) writeFileSync(join(out, 're-anchor.png'), png)
    file.icons.push({ data: Data.RawIconItem.from(png, size, size, 32) })
  }
  writeFileSync(join(out, 're-anchor.ico'), Buffer.from(file.generate()))
}

app
  .whenReady()
  .then(generate)
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
