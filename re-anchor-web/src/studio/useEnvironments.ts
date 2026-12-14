import { useState, useRef, useCallback, useEffect } from 'react'

import type { Workspace, Environment, Task } from '../contracts'
import { api, fault, invoke, setWorkspace, stopPreview } from '../bridge'

import { defaultURL } from './navigation'

const getTasks = (id: string) => api<Task[]>('/tasks?envId=' + encodeURIComponent(id))

export function useEnvironments(workspace: Workspace, onActivated: () => void) {
  const [envs, setEnvs] = useState<Environment[]>([])
  const [env, setEnv] = useState<Environment>()
  const [tasks, setTasks] = useState<Task[]>([])
  const [taskId, selectTask] = useState('')
  const task = tasks.find((item) => item.id === taskId) || tasks[0]
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // Ignore task responses from an environment the operator has already left.
  const active = useRef('')
  const reload = useCallback(async (choose?: string) => {
    const id = active.current
    if (!id) return
    const fresh = await getTasks(id)
    if (id !== active.current) return
    setTasks(fresh)
    if (choose) selectTask(choose)
  }, [])
  async function load(id?: string) {
    const records = await api<Environment[]>('/environments')
    if (!records.length)
      records.push(await api<Environment>('/environments', 'POST', { name: '默认环境' }))
    const next = records.find((e) => e.id === id) || records[0]
    if (active.current !== next.id) {
      const list = await getTasks(next.id)
      if (active.current && workspace === 'browse') await stopPreview()
      await setWorkspace('browse')
      await invoke('view.navigate', { envId: next.id, url: defaultURL })
      active.current = next.id
      setTasks(list)
      selectTask('')
      onActivated()
    }
    setEnv(next)
    setEnvs(records)
  }
  async function initialize() {
    setError('')
    setLoading(true)
    try {
      await load()
    } catch (e) {
      setError(fault(e))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void initialize()
  }, [])

  return { env, envs, tasks, task, selectTask, reload, load, loading, error, initialize }
}
