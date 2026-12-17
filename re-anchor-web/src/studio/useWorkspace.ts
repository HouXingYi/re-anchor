import { useCallback, useEffect, useRef, useState } from 'react'
import { emptyListing, type Listing } from '../contracts'
import { api, fault, hideView, invoke, setWorkspace } from '../bridge'

type Resume = { env: string; url: string }

const loadListing = (id: string) => api<Listing>('/studio?envId=' + encodeURIComponent(id))

export function useWorkspace() {
  const [envId, setEnvId] = useState('')
  const [data, setData] = useState(emptyListing)
  const [resumed, setResumed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const sequence = useRef(0)
  const savedLocation = useRef<Resume>()
  const reload = useCallback(async () => {
    if (!envId) return
    const token = ++sequence.current
    const fresh = await loadListing(envId)
    if (token === sequence.current) setData(fresh)
  }, [envId])

  const initialize = useCallback(async () => {
    const token = ++sequence.current
    setLoading(true)
    setError('')
    try {
      const resume = (savedLocation.current ??= await invoke<Resume | undefined>('view.resume'))
      const search = resume ? '?resumeEnvId=' + encodeURIComponent(resume.env) : ''
      const { id } = await api<{ id: string }>('/workspace' + search)
      const listing = await loadListing(id)
      if (token !== sequence.current) return
      await hideView()
      await setWorkspace('browse')
      await invoke('view.environment', { envId: id })
      let opened = false
      if (resume?.env === id) {
        // Development resumes the last page only when it belongs to this workspace.
        try {
          await invoke('view.navigate', { envId: id, url: resume.url })
          opened = true
        } catch {
          // The start page is still usable when the last URL no longer opens.
        }
      }
      if (token !== sequence.current) return
      setData(listing)
      setResumed(opened)
      setEnvId(id)
    } catch (reason) {
      if (token === sequence.current) setError(fault(reason))
    } finally {
      if (token === sequence.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void initialize()
    return () => {
      sequence.current++
    }
  }, [initialize])
  return { envId, data, reload, loading, error, initialize, resumed }
}
