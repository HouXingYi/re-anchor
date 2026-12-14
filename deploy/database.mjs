import { startDatabase, stopDatabase } from './lib/podman.mjs'
import { prepareKeyFile } from './lib/paths.mjs'
const action = process.argv[2]
if (action === 'start') {
  prepareKeyFile()
  await startDatabase()
} else if (action === 'stop') {
  stopDatabase()
} else throw Error('使用 node deploy/database.mjs start 或 stop')
