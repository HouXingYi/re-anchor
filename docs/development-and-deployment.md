# 开发与集中部署

## 开发时保持一个终端运行

从仓库根目录执行 `pnpm dev`。开发启动器只管理自己创建的进程。关闭窗口会收进托盘，右键托盘退出客户端后，Java、Agent、Vite 和文件监听仍在运行。再次执行 `pnpm dev` 会打开客户端。要停止整个开发会话，先保存草稿，再按 Ctrl+C 或执行 `pnpm dev:stop`。

| 修改位置 | 保存后的处理 |
| --- | --- |
| Web | 由 Vite 在 127.0.0.1 的 5173 端口提供工作台。支持 React 和 CSS 热更新，部分模块变化可能触发整页刷新 |
| Agent 的 app 目录 | 监听 Python 源码，仅重新启动 Agent。正在进行的分析可能中断，重新发起前检查 AI 记录 |
| Server 的 src/main 或 pom.xml | Maven 编译到独立的 target/dev，编译成功后单独重启服务。Flyway 迁移会作用于当前开发库 |
| Extension、Desktop、Testing | 只构建改动的工程。终端提示后在工作台按 Ctrl+Shift+R，或执行 `pnpm dev:restart desktop` 并确认 |
| Matcher | 先编译 SDK，再并行更新扩展和实验室。确认重启客户端后一起加载 |
| 依赖、锁文件、启动器 | 停止后重新启动。要强制重新安装依赖，可在停止后执行 `pnpm run setup` |

客户端重启会尝试恢复本账号原浏览环境和网址。页面临时表单、弹窗、草稿不跨进程保留。开发期不要同时让多个进程重写同一份 dist。Java 编译失败时先修复错误后保存。服务重启期间暂缓提交。可用 `pnpm dev:status` 查看当前 PID 和端口。

日常启动跳过临时 MySQL 和集成测试。需要整体验证时用 Node 22.12+ 安装 Playwright Chromium，再执行 `pnpm verify`。需要从干净的数据库调试，可在新终端设置 `$env:RA_DEV_ISOLATED='1'` 后执行 `pnpm dev`，客户端最小化启动，使用独立临时目录、临时 MySQL 和模拟模型。控制命令也要带相同环境变量。两种模式都使用 5173，同一时间选一种。停止隔离会话会删除临时数据库。

## 集中式服务端

服务端统一保存昵称、环境、常用网站、访问策略、快照、健康度、自愈待办、样本和报告。收藏会把当前网址及名称同步到同一账号。Electron 负责网站登录、实时匹配和拦截，网站 Cookie、AI 记录以及每个环境最后打开的网址保留在当前电脑。上次浏览记录使用本机加密存储，系统加密不可用时仅保留在运行中的客户端。各客户端从服务端加载数据，当前没有向其他在线客户端主动推送修改的机制。

**昵称就是身份。** 任意知道同一个昵称的人都能读写该账号的数据，包括已有截图。请限制在互信人员可访问的网络内，避免存入敏感资料。集中部署下，策略和截图会离开本机传至 Java。模型调用由服务端 Agent 负责，密钥只配置在服务端。

1. 在部署主机上准备 Docker Compose v2。从 `deploy/compose` 运行以下命令。若启用外部模型，先在初始化后配置仓库根目录的 `.secrets/kimi.key`。

   ```powershell
   .\initialize.ps1
   $env:RA_ALLOWED_HOSTS = 'anchor.example.internal'
   docker compose up -d --build --wait
   Invoke-RestMethod http://127.0.0.1:18080/health
   ```

2. 在同机 HTTPS 反向代理上配置内网站点及客户端信任的证书，将 `/api/v1/` 原路径转发至 `http://127.0.0.1:18080`，保留 Host、Authorization、各请求标识和 `X-RA-Trace` 回执。允许 16 MiB 请求和至少 95 秒响应等待。域名按实际替换。不要将请求体、登录令牌或回答回执写入代理日志。Compose 默认只在主机回环口映射 Java，数据库和 Agent 仅容器网络内可用。
3. 服务端升级前按[备份与恢复](../deploy/compose/BACKUP.md)备份，V6 为每个 V5 环境保留原 ID，统一分配给「本地用户」。V7 增加按账号保存的收藏，现有账号会获得一条可移除的 B 站快捷方式。使用支持收藏的客户端访问 V7 服务。生产数据和开发库分开。

## 独立 Windows 客户端

在 Windows 构建机执行 `pnpm package:win`。分发完整的 `out/ReAnchor-win-x64` 目录（其他架构按实际目录名），包含内置扩展、匹配 SDK、工作台和实验室。客户端机器无需部署 Java、Python 或数据库。目前为未签名便携版。

在 `ReAnchor.exe` 旁新建 `server.json`，替换为真实 HTTPS 站点根地址，不含路径、查询参数、用户名或密码。

```json
{ "url": "https://anchor.example.internal" }
```

完全退出客户端再重新打开。也可用 `RA_API_URL` 指定地址，优先于文件。源代码联调远程服务可在已有构建后设置该变量再用 `pnpm start`。默认和本地开发命令仍连接回环服务。检查包时运行 `node deploy/local.mjs --check-package`，需要有最新的服务端 JAR 和本地开发依赖，检查使用隔离环境。

首次输入 1 到 32 个字符的昵称会创建账号。忽略首尾空白和大小写，按 Unicode NFKC 规范化。重复输入进入原账号。支持系统加密存储时，桌面端会保存当前会话，启动时向服务端验证，最多有效 30 天。点击右上角昵称可退出当前设备的会话。离线退出会清除当前设备的登录信息，服务端无法收到注销请求时原令牌仍可能有效至到期。
