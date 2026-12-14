import { useEffect, useState } from 'react'
import { api } from '../bridge'

// Editing the local key file changes the mode without restarting either service.
export function useAgentMode() {
  const [mode, setMode] = useState('')
  useEffect(() => {
    let revision = 0
    const refresh = async () => {
      const request = ++revision
      const capabilities = await api<{ mode: string }>('/capabilities').catch(() => ({
        mode: 'off',
      }))
      if (revision === request) setMode(capabilities.mode)
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      revision++
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return mode
}
