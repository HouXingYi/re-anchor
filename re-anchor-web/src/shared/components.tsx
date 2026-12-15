import { useLayoutEffect, useState, type ReactNode } from 'react'
import { App, Modal } from 'antd'
import { BadgeCheck } from 'lucide-react'

import { fault, hideView } from '../bridge'

import { useStudio } from './hooks'

/** Electron draws WebContentsView over the renderer. Hide it before presenting any dialog. */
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

export function Heading({ children, extra }: { children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="line">
      <h3>{children}</h3>
      {extra}
    </div>
  )
}

export function Mode({ value }: { value?: string }) {
  if (value === 'fixture') return <span className="badge">本地样例</span>
  if (value === 'external' || value === 'live')
    return (
      <span className="badge" title="分析会发送页面信息与截图至外部模型">
        外部模型
      </span>
    )
  return (
    <span
      className="badge"
      title="本机启动时，将 Kimi 开放平台密钥写入项目根目录的 .secrets/kimi.key，然后切回工作台"
    >
      手动模式
    </span>
  )
}

export function Success({ children }: { children: ReactNode }) {
  return (
    <div className="note positive">
      <BadgeCheck size={16} />
      <div>{children}</div>
    </div>
  )
}
