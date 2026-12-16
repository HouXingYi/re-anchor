import { useCallback, useEffect, useRef, useState } from 'react'
import { emptyListing, type Listing, type Environment } from '../contracts'
import { api, invoke, hideView, setWorkspace, stopPreview, fault } from '../bridge'

type Resume = { env: string; url: string }

export const loadListing = (id: string) => api<Listing>('/studio?envId=' + encodeURIComponent(id))

/** A delayed observation may complete after the operator switched environments. */
export function useEnvironments(onActivated: (opened: boolean) => void) {
  const [envs, setEnvs] = useState<Environment[]>([])
  const [env, setEnv] = useState<Environment>()
  const [data, setData] = useState(emptyListing)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const active = useRef('')
  const sequence = useRef(0)
  const reload = useCallback(async () => {
    const id = active.current
    if (!id) return
    const token = ++sequence.current
    const fresh = await loadListing(id)
    if (active.current === id && token === sequence.current) setData(fresh)
  }, [])
  async function load(id?: string, resume?: Resume) {
    const records = await api<Environment[]>('/environments')
    if (!records.length)
      records.push(await api<Environment>('/environments', 'POST', { name: '默认环境' }))
    const next = records.find((e) => e.id === id) || records[0]
    if (next.id !== active.current) {
      const initial = await loadListing(next.id)
      if (active.current) await stopPreview()
      await hideView()
      await setWorkspace('browse')
      if (active.current) await invoke('view.environment', { envId: next.id })
      let opened = false
      if (resume?.env === next.id) {
        try {
          await invoke('view.navigate', { envId: next.id, url: resume.url })
          opened = true
        } catch {
          // A failed development resume still allows opening a page from Home.
        }
      }
      active.current = next.id
      sequence.current++
      setData(initial)
      onActivated(opened)
    }
    setEnv(next)
    setEnvs(records)
  }
  async function initialize() {
    setLoading(true)
    setError('')
    try {
      const resume = active.current ? undefined : await invoke<Resume | undefined>('view.resume')
      await load(active.current || resume?.env, resume)
    } catch (e) {
      setError(fault(e))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void initialize()
  }, [])
  return { envs, env, data, reload, load, loading, error, initialize }
}
