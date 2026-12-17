/**
 * 本文件职责：提供跨模块复用的基础 UI 原语组件（原生视图避让弹窗 Sheet、标题行 Heading、AI 模式徽章 Mode、成功提示条 Success）。
 * 在界面/业务链路中的位置：位于 src/shared/components/，被导航栏、书签编辑、AI 对话栏及策略管理弹窗统一引用。
 */

import { useLayoutEffect, useState, type ReactNode } from 'react'
import { App, Modal } from 'antd'
import { BadgeCheck } from 'lucide-react'

import { fault, hideView } from '../../lib/bridge'

import { useStudio } from '../hooks/useStudio'

/**
 * 适配 Electron 原生视图层的统一模态弹窗组件。
 * 因为 Electron 的 WebContentsView 绘制在前端 DOM 之上方，打开弹窗前必须先通知宿主隐藏原生视图，
 * 待隐藏完成后再显示 Modal，关闭或卸载时通知工作台恢复原生视图显示。
 *
 * @param props.title 弹窗标题
 * @param props.children 弹窗主体内容
 * @param props.close 关闭回调
 * @param props.width 弹窗宽度，默认 540px
 * @param props.locked 是否锁定关闭（提交中禁止点击遮罩或按 Esc 关闭）
 */
export function Sheet({
  title,
  children,
  close,
  width = 540,
  locked = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  width?: number
  locked?: boolean
}) {
  const { showModal } = useStudio()
  const [visible, setVisible] = useState(false)
  const { message } = App.useApp()
  // 在首帧绘制前同步声明弹窗打开并异步隐藏原生 WebContentsView，防止原生页面遮挡弹窗
  useLayoutEffect(() => {
    let active = true
    showModal(true)
    hideView()
      .then(() => {
        if (active) setVisible(true)
      })
      .catch((error) => {
        if (active) {
          void message.error(fault(error))
          close()
        }
      })
    return () => {
      active = false
      showModal(false)
    }
  }, [])
  return (
    <Modal
      title={title}
      open={visible}
      width={width}
      footer={null}
      onCancel={close}
      centered
      maskClosable={!locked}
      keyboard={!locked}
      closable={!locked}
    >
      <div className="sheet-body">{children}</div>
    </Modal>
  )
}

/**
 * 左右分布的标题行容器，左侧展示标题，右侧可放置附属徽章或操作按钮。
 *
 * @param props.children 标题内容
 * @param props.extra 可选的右侧扩展区
 */
export function Heading({ children, extra }: { children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="line">
      <h3>{children}</h3>
      {extra}
    </div>
  )
}

/**
 * 展示当前 AI 服务运行模式的状态徽章（本地样例 / 外部模型 / 手动模式）。
 *
 * @param props.value 后端 /capabilities 返回的能力模式字符串
 */
export function Mode({ value }: { value?: string }) {
  if (value === 'fixture') return <span className="badge">本地样例</span>
  if (value === 'external' || value === 'live')
    return (
      <span className="badge" title="分析会发送页面信息与截图至外部模型">
        外部模型
      </span>
    )
  return (
    <span className="badge" title="AI 暂不可用。请检查服务端模型配置，仍可手动点选目标。">
      手动模式
    </span>
  )
}

/**
 * 正向成功反馈提示框组件，带对勾图标与绿色底纹。
 *
 * @param props.children 提示内容
 */
export function Success({ children }: { children: ReactNode }) {
  return (
    <div className="note positive">
      <BadgeCheck size={16} />
      <div>{children}</div>
    </div>
  )
}
