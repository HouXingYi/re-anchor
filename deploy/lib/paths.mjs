import { mkdirSync, openSync, closeSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../../', import.meta.url))
export const secretDirectory = join(root, '.secrets')
export const kimiKeyFile = join(secretDirectory, 'kimi.key')
export const desktopDirectory = join(root, 're-anchor-desktop')
export const agentDirectory = join(root, 're-anchor-agent')
export const serverJar = join(root, 're-anchor-server', 'target', 're-anchor-server.jar')

export function prepareKeyFile() {
  mkdirSync(secretDirectory, { recursive: true, mode: 0o700 })
  // Opening in append mode creates a missing file without truncating a configured key.
  closeSync(openSync(kimiKeyFile, 'a', 0o600))
}
