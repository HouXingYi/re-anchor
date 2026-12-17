/**
 * 本文件职责：管理登录后的工作台环境初始化、上次页面恢复、以及策略/规则/目标全量清单加载与刷新。
 * 在界面/业务链路中的位置：位于 src/features/studio/hooks/，由 Studio 顶层调用，负责完成桌面端环境绑定与核心业务数据拉取。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { emptyListing, type Listing } from '../../../lib/contracts'
import { api, fault, hideView, invoke, setWorkspace } from '../../../lib/bridge'

/** 桌面宿主返回的上次浏览位置快照（环境 ID + 网址）。 */
type Resume = { env: string; url: string }

/** 按环境 ID 拉取不包含快照正文的策略/规则/目标聚合清单。 */
const loadListing = (id: string) => api<Listing>('/studio?envId=' + encodeURIComponent(id))

/**
 * 初始化工作台运行环境并维护全量策略清单的自定义 Hook。
 *
 * 状态流转：
 * 1. 读取桌面端上次会话位置（view.resume），向后端申请或恢复当前账号的工作区环境 ID（/workspace）。
 * 2. 拉取该环境下的策略清单，重置桌面视图与工作区为 browse，并绑定原生视图所属环境（view.environment）。
 * 3. 若上次浏览位置属于当前工作区，尝试自动恢复打开该网页；失败时静默降级到起始页。
 *
 * @returns envId 当前环境 ID、data 策略清单、reload 刷新方法、loading/error 初始化状态、initialize 重试函数及 resumed 是否已自动恢复页面
 */
export function useWorkspace() {
  const [envId, setEnvId] = useState('')
  const [data, setData] = useState(emptyListing)
  const [resumed, setResumed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // 异步竞态版本号：确保组件卸载或重复初始化/刷新时，陈旧请求的响应不会覆盖最新状态
  const sequence = useRef(0)
  const savedLocation = useRef<Resume>()

  /** 重新拉取当前环境下的最新策略、规则与屏蔽目标列表。 */
  const reload = useCallback(async () => {
    if (!envId) return
    const token = ++sequence.current
    const fresh = await loadListing(envId)
    if (token === sequence.current) setData(fresh)
  }, [envId])

  /** 执行完整的工作台环境初始化序列，可在连接失败界面点击「重新连接」再次触发。 */
  const initialize = useCallback(async () => {
    const token = ++sequence.current
    setLoading(true)
    setError('')
    try {
      // 首次初始化时读取并缓存在途恢复位置，重连时复用同一恢复线索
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
        // 仅当上次停留的网址归属于当前恢复的工作区时，才自动重新打开该页面
        try {
          await invoke('view.navigate', { envId: id, url: resume.url })
          opened = true
        } catch {
          // 上次网址不可达时无需阻断启动，用户仍可正常停留在起始页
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

  // 挂载时启动环境初始化；卸载时递增版本号使在途异步流程自动失效
  useEffect(() => {
    void initialize()
    return () => {
      sequence.current++
    }
  }, [initialize])
  return { envId, data, reload, loading, error, initialize, resumed }
}
