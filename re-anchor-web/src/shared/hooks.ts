import { createContext, useContext, useLayoutEffect, useEffect, useRef, useState } from 'react'
import { App } from 'antd'

import type { Workspace, Environment, Task } from '../contracts'
import { fault, subscribe } from '../bridge'

export interface Controller {
  workspace: Workspace
  env: Environment
  task?: Task
  tasks: Task[]
  selectTask: (id: string) => void
  reload: (choose?: string) => Promise<void>
  switchTo: (view: Workspace) => void
  busy: boolean
  mode: string
  showModal: (open: boolean) => void
}

export const StudioContext = createContext<Controller | null>(null)

export const useStudio = () => useContext(StudioContext)!
export function useWire<T>(name: string, fn: (value: T) => void) {
  const listener = useRef(fn)
  useLayoutEffect(() => {
    listener.current = fn
  })
  useEffect(
    () =>
      subscribe((event) => {
        if (event.type === name) listener.current(event.payload as T)
      }),
    [name],
  )
}

export function useAction() {
  const { message } = App.useApp()
  const [pending, setPending] = useState(false)
  const locked = useRef(false)
  async function perform(work: () => Promise<unknown>, success?: string) {
    if (locked.current) return
    locked.current = true
    setPending(true)
    try {
      await work()
      if (success) void message.success(success)
    } catch (e) {
      void message.error(fault(e))
    } finally {
      setPending(false)
      locked.current = false
    }
  }
  return { perform, pending, message }
}
