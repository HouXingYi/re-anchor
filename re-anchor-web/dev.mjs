import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'

// Electron may only trust this origin after our own server has successfully bound it.
export async function startWorkbench() {
  const root = fileURLToPath(new URL('.', import.meta.url))
  const server = await createServer({
    root,
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      // Vite otherwise discovers the whole pnpm workspace, including local logs and credentials.
      fs: { allow: [root, fileURLToPath(new URL('../node_modules', import.meta.url))] },
    },
  })
  await server.listen()
  return server
}
