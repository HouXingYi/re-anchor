/**
 * 本文件职责：查询并动态刷新后端 AI 能力运行模式（如 external / fixture / off）。
 * 在界面/业务链路中的位置：位于 src/features/studio/hooks/，由 Studio 顶层调用并写入 StudioContext，驱动采集对话面板的状态徽章与可用性。
 */

import { useEffect, useState } from 'react'
import { api } from '../../../lib/bridge'

/**
 * 监听窗口聚焦并拉取后端 /capabilities 返回的 AI 模式。
 * 用户在本地修改密钥配置文件后切回工作台窗口时，无需重启客户端或服务端即可立即刷新 AI 可用状态。
 *
 * @returns 当前 AI 运行模式标识字符串（接口失败时回退为 'off'）
 */
export function useAgentMode() {
  const [mode, setMode] = useState('')
  useEffect(() => {
    // 递增版本号防止早先发起的慢请求回写覆盖更新后的模式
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
