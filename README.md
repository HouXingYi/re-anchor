# Re:Anchor

在 Electron 内置浏览器直接描述目标，或用鼠标点选。手动配置和 AI 对话修改同一份草稿，可以交替操作、撤销和重做。确认高亮后保存，启用策略即可在日常浏览时限制交互。页面发生变化时，用户可以打开原页面，对照历史快照发起 AI 修复。

[产品需求](docs/product-requirements.md) · [PRD](docs/prd.md) · [离线交互原型](docs/prototype/index.html) · [技术设计](docs/technical-design.md) · [重构计划](docs/execution-plan.md) · [验证记录](docs/implementation-status.md) · [接口](contracts/README.md)

## 在 Windows 开发

需要 Node.js 22.12+、pnpm 10、Java 21、Maven、uv 和 Podman。根目录执行以下命令，脚本会准备前端、扩展、Python Agent、Java 服务和本机 MySQL。

```powershell
pnpm dev
```

保留这个终端，日常改代码不用重复启动。首次会准备依赖和编译产物，之后按文件变化更新。Web 通过 Vite 热更新，Java 与 Python 各自重启。扩展、匹配器、实验室或 Electron 改动后，等终端提示，再按 **Ctrl+Shift+R** 确认重启客户端。重启会尝试重新打开浏览页，先保存草稿。已有的 `.\deploy\start.ps1` 也会调用同一开发启动器。

| 操作 | 命令 |
| --- | --- |
| 查看状态和端口 | `pnpm dev:status` |
| 单独重启 | `pnpm dev:restart agent`、`pnpm dev:restart server`、`pnpm dev:restart desktop` |
| 退出客户端后重新打开 | `pnpm dev`，服务和 Vite 会继续运行 |
| 停止开发会话 | 保存草稿后执行 `pnpm dev:stop` 或在原终端按 Ctrl+C，保留开发数据库 |
| 使用已有产物 | `pnpm local` 或 `.\deploy\start.ps1 -SkipBuild`，与开发会话分开运行 |
| 完整回归 | Node 22 环境中运行 `pnpm verify`，另可使用 `pnpm package:win` 生成客户端 |

登录后进入「浏览与采集」起始页，可输入网址、继续当前环境的上次浏览或打开常用网站。点击地址栏旁的星标收藏当前页。起始页显示最近收藏的四个，点击「查看全部」可搜索、排序、翻页、编辑和移除。每个账号预置一个可移除的 B 站科普视频入口。

## 登录和集中部署

**已有 V5 数据请用「本地用户」登录。** V6 保留原环境、策略、现场和样本。升级前请备份。更早的 V1 至 V4 仍会先执行清空旧录制任务的 V5 迁移。

首次输入昵称会创建独立账号。相同昵称进入同一个账号，右上角点击昵称可退出或切换。登录有效期 30 天。**知道昵称的人可以进入该账号，仅适合互信环境。**

Windows 便携客户端可独立连接集中部署的 Java 服务。将 `{"url":"https://anchor.example.internal"}` 写入与 `ReAnchor.exe` 同目录的 `server.json`，替换成实际服务地址。服务器运行 Java、Agent 和 MySQL。详见[开发与集中部署](docs/development-and-deployment.md)。

### 开发环境默认配置

| 组件 | 默认地址或位置 |
| --- | --- |
| 桌面浏览器 | 登录后显示起始页。「打开本地履约示例」可连接本机示例，默认 http://127.0.0.1:4173/ ，端口被占用时换用空闲端口 |
| MySQL 8.4 | Podman 容器 `re-anchor-mysql`，回环端口 13316，数据库 `re_anchor` |
| Spring Boot | http://127.0.0.1:18080/health |
| Python Agent | http://127.0.0.1:18001/health |
| Kimi | 将单行密钥放在 `.secrets/kimi.key`。仅 Python 读取。默认模型 `kimi-k3.1-pro`，可用 `RA_MODEL_ID` 指定兼容模型 |

配置外部模型后，发送对话、主动自愈和单独询问 AI 会使用模型额度。鼠标点选、调整配置和高亮不调用 AI。请求包含网址、意图、页面结构摘要和实际截图，可能包含可见的账号或业务数据。日常匹配和本地回归不调用模型。无密钥可通过本地候选采集。设置 `$env:RA_MODEL_MODE='fixture'` 后用 `pnpm local` 可使用固定模拟结果，恢复时移除此环境变量。`pnpm check:kimi` 只查询模型列表。

## 核对一次 AI 配置

发送对话后，先检查当前网址与模型建议是否匹配，再用本地引擎预检目标。未通过时保留原草稿、输入和撤销记录。可以补充说明后重发，无需重新点选。停留在屏蔽预览时可点「恢复高亮」回到核对视图。

右上角的「AI 记录」可查看本机最近 100 次分析。先看模型服务是否响应，再看建议是否通过本地验证。用供应商的请求 ID 核对平台用量。本地编号和回答 ID 各自独立。没有取到的 Token 数不会按零计算。点击、手动编辑、归档回答检查均不发模型请求。

## 三分钟主流程

1. 在「浏览与采集」打开履约示例。点「点选目标」，点网页的「待发货」，确认橙框只包住这个按钮。也可直接向 AI 发送「屏蔽待发货和北岸直营店」，核对两个独立目标，再说「改成模糊屏蔽」。撤销、重做会同步更新配置和高亮。
2. 选择透明屏蔽，保存到新策略。此时仍能操作网页。到「访问策略」启用该策略，返回原页点击「待发货」，应看到限制提示。关闭策略后按钮恢复，无需刷新。
3. 点目标名查看截图和静态快照，另存为测试用例。在「测试实验室」选择真实采集，核对预期和实际节点。
4. 在目标行点「AI 自愈」。手动进入需要的页面状态后点「开始 AI 自愈」，核对报告和高亮。拒绝不写入。确认后，目标指纹与快照一起替换，实验室多出一条修复前后的用例。

要复核视频页范围，在「测试实验室」打开「AI 无点选专项」，选择「普通视频范围与分 P」，点「检查归档回答」。查看重新匹配结果和 10 个网址示例，无需配置密钥。

要测试动态列表，可打开示例的 `/?case=baseline&ready=1`。点商品行里的编辑按钮，选择每行同类对象，确认高亮不含收货信息中的同名按钮。用匹配不同 case 参数的 URL 正则验证换序与新增行，例如 `^http://127\.0\.0\.1:4173/\?case=(baseline|reorder|growth)&ready=1$`。使用其他端口时相应修改。

## 验证

```powershell
pnpm --filter @re-anchor/testing exec playwright install chromium
pnpm test
pnpm typecheck
pnpm smoke
uv run --project re-anchor-agent --frozen pytest re-anchor-agent/tests
pnpm check:server
pnpm check:local
```

`pnpm check:server` 和 `pnpm check:local` 使用独立临时 MySQL，后者还使用模拟模型和临时浏览器配置。首次可直接用 `.\deploy\start.ps1 -Check`。单独使用示例站点可执行 `pnpm fixtures`。部署参考 [服务说明](re-anchor-server/README.md) 和 [备份恢复](deploy/compose/BACKUP.md)。

## 工程入口

| 目录 | 负责内容 |
| --- | --- |
| [re-anchor-web](re-anchor-web/README.md) | React 四工作区及交互 |
| [re-anchor-desktop](re-anchor-desktop/README.md) | Electron 主进程、视图、原生截图和实验室隔离 |
| [re-anchor-extension](re-anchor-extension/README.md) | 内置扩展、跨框架通信、采集、实时屏蔽和出现条件 |
| [re-anchor-matcher](re-anchor-matcher/README.md) | 无网络依赖的 TypeScript 元素匹配 SDK |
| [re-anchor-server](re-anchor-server/README.md) | Java 业务 API、事务及 Flyway |
| [re-anchor-agent](re-anchor-agent/README.md) | 多模态分析与结构化建议 |
| [re-anchor-testing](re-anchor-testing/README.md) | 合成站点、静态快照验证、浏览器测试 |
