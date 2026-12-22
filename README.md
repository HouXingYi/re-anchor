# Re:Anchor

在 Electron 内置浏览器直接描述目标，或用鼠标点选。手动配置和 AI 对话修改同一份草稿，可以交替操作、撤销和重做。确认高亮后保存，启用策略即可在日常浏览时限制交互。在「访问策略」可启停规则、查看快照并重新采集目标。

[产品需求](docs/product-requirements.md) · [PRD](docs/prd.md) · [历史离线原型](docs/prototype/index.html) · [技术设计](docs/technical-design.md) · [历史重构计划](docs/execution-plan.md) · [历史验证记录](docs/implementation-status.md) · [接口](contracts/README.md)

## 整页屏蔽

在「浏览与采集」中打开网页，点击右侧「点选目标」旁的「屏蔽整页」。已选中元素时也可以从「重选」旁进入。默认仅屏蔽当前完整网址。若需忽略查询参数和锚点，选择「同一路径的所有网址」。可先预览，再点「确认屏蔽」。

首次确认会创建并启用新策略。也可选择已有策略，停用的策略只保存规则，待启用后生效。采集中的元素草稿和清单不会一并提交。要恢复访问，在受限页点击「管理访问策略」，停用对应策略或删除该规则，然后返回浏览页刷新。

整页屏蔽默认优先使用 [Re:Anchor 定制内核](re-anchor-kernel/README.md)。没有定制接口时，普通 Electron 自动通过主进程的 `webRequest` 拦截命中的主页面，其他网址照常访问。两种模式共用采集入口、策略和受限页。规则加载或同步失败时仍会暂停该环境的网页访问。

日常 `npm run dev` 会自动选择运行时。需要原生拦截时，在 Windows x64、Apple Silicon 或 Intel Mac 上按[内核环境要求](re-anchor-kernel/README.md#新机器首次构建)准备编译工具，执行 `npm run kernel:build`。它会下载锁定的上游源码、还原定制代码、编译、安装依赖并验收。成功后重启客户端即可使用。

## 在 Windows 开发

需要 Node.js 22.12+、pnpm 10、Java 21、Maven、uv 和 Podman。根目录执行以下命令，脚本会准备前端、扩展、Python Agent、Java 服务和本机 MySQL。

```powershell
pnpm dev
```

保留这个终端，日常改代码不用重复启动。首次会准备依赖和编译产物，之后按文件变化更新。Web 通过 Vite 热更新，Java 与 Python 各自重启。扩展、匹配器或 Electron 改动后，等终端提示，再按 **Ctrl+Shift+R** 确认重启客户端。重启会尝试重新打开浏览页，先保存草稿。已有的 `.\deploy\start.ps1` 也会调用同一开发启动器。

| 操作 | 命令 |
| --- | --- |
| 查看状态和端口 | `pnpm dev:status` |
| 单独重启 | `pnpm dev:restart agent`、`pnpm dev:restart server`、`pnpm dev:restart desktop` |
| 退出客户端后重新打开 | `pnpm dev`，服务和 Vite 会继续运行 |
| 停止开发会话 | 保存草稿后执行 `pnpm dev:stop` 或在原终端按 Ctrl+C，保留开发数据库 |
| 使用已有产物 | `pnpm local` 或 `.\deploy\start.ps1 -SkipBuild`，与开发会话分开运行 |
| 完整回归 | Node 22 环境中运行 `pnpm verify`，另可使用 `pnpm package:win` 生成客户端 |

登录后进入「浏览与采集」起始页，可输入网址、继续本机的上次浏览或打开常用网站。点击地址栏旁的星标收藏或直接取消收藏当前页。起始页显示最近收藏的四个，点击「查看全部」可搜索、排序、翻页、编辑和移除。每个账号预置一个可移除的 B 站科普视频入口。

## 登录和集中部署

**已有 V5 数据请用「本地用户」登录。** V6 保留原环境和策略。V8 为每个账号固定一个主工作区，优先沿用已有策略的工作区。曾建立多个环境的账号默认只显示主工作区。其他环境的数据和网站登录分区仍保留，可按原 ID 恢复。升级前请备份。更早的 V1 至 V4 仍会先执行清空旧录制任务的 V5 迁移。

首次输入昵称会创建独立账号。相同昵称进入同一个账号，右上角点击昵称可退出或切换。登录有效期 30 天。**知道昵称的人可以进入该账号，仅适合互信环境。**

Windows 便携客户端可独立连接集中部署的 Java 服务。将 `{"url":"https://anchor.example.internal"}` 写入与 `ReAnchor.exe` 同目录的 `server.json`，替换成实际服务地址。服务器运行 Java、Agent 和 MySQL。详见[开发与集中部署](docs/development-and-deployment.md)。

### 开发环境默认配置

| 组件 | 默认地址或位置 |
| --- | --- |
| 桌面浏览器 | 登录后显示起始页。可输入网址、打开常用网站或继续本机上次浏览 |
| MySQL 8.4 | Podman 容器 `re-anchor-mysql`，回环端口 13316，数据库 `re_anchor` |
| Spring Boot | http://127.0.0.1:18080/health |
| Python Agent | http://127.0.0.1:18001/health |
| Kimi | 将单行密钥放在 `.secrets/kimi.key`。仅 Python 读取。默认模型 `kimi-k3.1-pro`，可用 `RA_MODEL_ID` 指定兼容模型 |

配置外部模型后，发送采集对话 会使用模型额度。鼠标点选、调整配置和高亮不调用 AI。请求包含网址、意图、页面结构摘要和实际截图，可能包含可见的账号或业务数据。日常匹配和本地回归不调用模型。无密钥可通过本地候选采集。设置 `$env:RA_MODEL_MODE='fixture'` 后用 `pnpm local` 可使用固定模拟结果，恢复时移除此环境变量。`pnpm check:kimi` 只查询模型列表。

## 核对一次 AI 配置

右栏上方可直接用 AI 定位目标或调整已选范围。需要补充线索时，点「点选参考」，选中网页上的对象后继续原来的请求。浏览器核对当前页面的命中范围并高亮。未通过时保留原草稿、输入和撤销记录。停留在屏蔽预览时可点「恢复高亮」回到核对视图。

开发排查时，可在启动前设置 $env:RA_AI_DIAGNOSTICS='1'，在开发终端查看请求编号、处理阶段和结果。日常查看结果直接以当前对话及目标高亮为准。

## 三分钟主流程

1. 在「浏览与采集」打开网页。点选或直接向 AI 描述目标，核对高亮范围。可在同一轮再用点选或对话调整。
2. 点击「直接保存」，或将当前目标「加入清单」后勾选批量保存。新策略默认停用，在「访问策略」启用后返回网页验证。停用可以立即恢复网站交互。
3. 在「访问策略」点目标名称查看已保存快照。需要更改定位时选择「重新采集」，在原页面核对高亮并保存。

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
| [re-anchor-web](re-anchor-web/README.md) | React 工作台，包含浏览与采集、访问策略 |
| [re-anchor-desktop](re-anchor-desktop/README.md) | Electron 主进程、视图、原生截图和扩展连接 |
| [re-anchor-extension](re-anchor-extension/README.md) | 内置扩展、跨框架通信、采集、实时屏蔽 |
| [re-anchor-matcher](re-anchor-matcher/README.md) | 无网络依赖的 TypeScript 元素匹配 SDK |
| [re-anchor-server](re-anchor-server/README.md) | Java 业务 API、事务及 Flyway |
| [re-anchor-agent](re-anchor-agent/README.md) | 多模态分析与结构化建议 |
| [re-anchor-testing](re-anchor-testing/README.md) | 合成站点、静态快照验证、浏览器测试 |
