// Verify migrations and server behaviour on the same MySQL version as the desktop.
import { root } from './lib/paths.mjs'
import { startDatabase } from './lib/podman.mjs'
import { LocalProcesses } from './lib/processes.mjs'

const processes = new LocalProcesses()
const database = await startDatabase({ isolated: true })
const mavenArgs = ['-B', '-ntp', '-f', 're-anchor-server/pom.xml', 'package']
// On Windows Maven is a .cmd file. Only fixed arguments go through the command interpreter.
const [executable, ...args] =
  process.platform === 'win32'
    ? ['cmd.exe', '/d', '/c', 'mvn', ...mavenArgs]
    : ['mvn', ...mavenArgs]
try {
  await processes.run(executable, args, root, {
    RA_TEST_URL: database.url,
    RA_TEST_USERNAME: database.username,
    RA_TEST_PASSWORD_FILE: database.passwordFile,
  })
} finally {
  database.cleanup()
}
