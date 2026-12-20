/**
 * 本文件职责：定义工作台全局上下文（StudioContext）及三个高频复用 Hook（useStudio、useWire、useAction）。
 * 在界面/业务链路中的位置：位于 src/shared/hooks/，向上由 Studio 注入上下文状态，向下被浏览、采集与策略管理全部子组件消费。
 */

import { createContext, useContext, useLayoutEffect, useEffect, useRef, useState } from 'react'
import { App } from 'antd'

import type { Workspace, Destination, Listing } from '../../lib/contracts'
import { fault, subscribe } from '../../lib/bridge'

/** 工作台全局控制器接口，向子模块暴露当前工作区、策略数据、命中状态与页面调度方法。 */
export interface Controller {
  workspace: Workspace
  /** 多标签采集子会话所在标签与激活状态。窗口级组件不携带此作用域。 */
  tabId?: string
  tabActive?: boolean
  /** 激活代次防止快速离开又回到同一标签时接受上次激活的消息。 */
  tabActivation?: number
  envId: string
  data: Listing
  hits: string[]
  destination: Destination
  lock: (busy: boolean, pending?: boolean) => void
  activeDialog: boolean
  reload: () => Promise<void>
  switchTo: (view: Workspace, destination?: Destination) => Promise<void>
  busy: boolean
  mode: string
  showModal: (open: boolean) => void
}

/** 工作台上下文容器，由 Studio 根组件负责提供实际值。 */
export const StudioContext = createContext<Controller | null>(null)

/** 读取工作台全局控制器，必须在 StudioContext.Provider 子树内调用。 */
export const useStudio = () => useContext(StudioContext)!

/**
 * 订阅桌面宿主按事件类型推送的实时消息。
 * 使用 ref 保存最新回调，避免回调引用变化导致反复退订和重订阅 IPC 监听器。
 *
 * @param name 要监听的事件名（对应 WireEvent.type）
 * @param fn 收到匹配事件后的处理回调
 */
export function useWire<T>(name: string, fn: (value: T) => void) {
  const studio = useContext(StudioContext)
  const listener = useRef({
    fn,
    tabId: studio?.tabId,
    tabActive: studio?.tabActive,
    activation: studio?.tabActivation,
  })
  // 在 DOM 变更提交阶段同步刷新回调引用，确保下一帧内到达的宿主事件总是调用最新闭包
  useLayoutEffect(() => {
    listener.current = {
      fn,
      tabId: studio?.tabId,
      tabActive: studio?.tabActive,
      activation: studio?.tabActivation,
    }
  })
  useEffect(
    () =>
      subscribe((event) => {
        if (event.type !== name) return
        const binding = listener.current
        const scope = event.payload as { tabId?: string; activation?: number } | undefined
        if (
          binding.tabId &&
          (binding.tabActive === false ||
            scope?.tabId !== binding.tabId ||
            (binding.activation !== undefined && scope.activation !== binding.activation))
        )
          return
        binding.fn(event.payload as T)
      }),
    [name],
  )
}

/**
 * 封装带互斥锁与全局消息提示的异步交互执行器。
 * 防止用户在请求未完成时重复点击触发并发写操作，并统一通过 Ant Design message 反馈成功或异常。
 *
 * @returns perform 执行器、pending 加载状态以及 message 实例
 */
export function useAction() {
  const { message } = App.useApp()
  const [pending, setPending] = useState(false)
  // 用 ref 做同步防重入锁，避免同一事件循环内连续两次调用绕过 React 异步 state 更新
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
