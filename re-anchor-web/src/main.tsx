import { createRoot } from 'react-dom/client'
import { App, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'

import { Studio } from './studio/Studio'
import { connect, fault } from './bridge'

import './styles.css'

const mount = createRoot(document.getElementById('root')!)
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
        <App>
          <Studio />
        </App>
      </ConfigProvider>,
    ),
  )
  .catch((error) => mount.render(<main className="fatal">{fault(error)}</main>))
