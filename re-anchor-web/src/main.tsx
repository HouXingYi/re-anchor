/**
 * 本文件职责：React 应用根入口，负责检测桌面端桥接连接、配置 Ant Design 中文主题并挂载登录门禁组件。
 * 在界面/业务链路中的位置：对应 index.html 的入口脚本，是整个元素指纹工作台渲染进程的启动起点。
 */

import { createRoot } from 'react-dom/client'
import { ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'

import { AccountGate } from './features/studio/components/AccountGate'
import { connect, fault } from './lib/bridge'

import './styles.css'

const mount = createRoot(document.getElementById('root')!)

// 先校验与 Electron 桌面宿主的桥接连接：连接成功则进入登录门禁，否则展示致命错误页
connect()
  .then(() =>
    mount.render(
      <ConfigProvider
        locale={zhCN}
        theme={{
          token: {
            colorPrimary: '#275be6',
            colorInfo: '#275be6',
            borderRadius: 7,
            controlHeight: 34,
            fontSize: 13,
            colorText: '#18253b',
            colorTextSecondary: '#596980',
            colorBorder: '#d9e0eb',
            fontFamily: 'Inter, "Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif',
          },
          components: {
            Button: { primaryShadow: '0 1px 2px #1949b522', fontWeight: 550 },
            Modal: { borderRadiusLG: 14 },
          },
        }}
      >
        <AccountGate />
      </ConfigProvider>,
    ),
  )
  .catch((error) => mount.render(<main className="fatal">{fault(error)}</main>))
