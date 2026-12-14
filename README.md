# Re:Anchor

Electron 内置浏览器中的元素采集、实时识别与回放维护工具。首版面向单机环境。业务页面的登录态保存在本机浏览器分区，产品本身没有账号系统。

[执行计划](docs/execution-plan.md) · [实测范围](docs/implementation-status.md) · [PRD](docs/prd.md) · [技术设计](docs/technical-design.md) · [接口契约](contracts/README.md)

## 在 Windows 运行

在项目根目录使用 PowerShell。需要已初始化 Linux 虚拟机的 Podman、Node.js 22.12 以上、pnpm 10、Java 21、Maven 3.9、Python 3.11 至 3.13 和 uv。首次运行需要下载依赖和 MySQL 镜像。

```powershell
.\deploy\start.ps1
```

启动器构建桌面和服务端，先在临时 MySQL 上跑 Java 测试，再启动持久数据库、Java 和 Python，最后打开 Electron。已有构建且没有修改源码时可以运行 `.\deploy\start.ps1 -SkipBuild`。只运行 `pnpm start` 会假定服务端已启动。

| 组件 | 本机地址 | 生命周期 |
| --- | --- | --- |
| Podman 容器 `re-anchor-mysql` | `127.0.0.1:13316`，数据库 `re_anchor`，用户 `ra_app` | 默认保留容器和卷 `re-anchor-mysql-data`。单独启停用 `pnpm db:start` 和 `pnpm db:stop`。 |
| Spring Boot | `127.0.0.1:18080` | 启动时自动执行 Flyway 迁移，快照文件保存在 `.local/app/data/snapshots`。 |
| Python Agent | `127.0.0.1:18001` | 与 Java 一起随本次桌面会话退出。只有它访问模型接口。 |

首次启动自动生成本机数据库口令与 Podman Secret。用数据库客户端连接时，业务账户口令取自 `.secrets/mysql-app`。请保留该目录及对应卷，勿提交或分享。旧版本的 H2 文件仍在原处，启动器不会自动导入历史数据。备份时应同时保留 MySQL 数据、对应凭据和快照文件。浏览器登录状态由 Electron 的本地分区单独管理。

### 启用 Kimi

把 **Kimi 国内开放平台的 API Key** 写入项目根目录的 `.secrets/kimi.key`。文件只写一行原始密钥，不带引号、变量名或 `Bearer` 前缀。默认使用 [Kimi K3.1 Pro](https://platform.kimi.com/docs/models)，详见 [Agent 配置与数据范围](re-anchor-agent/README.md)。

```powershell
notepad .\.secrets\kimi.key
# 可选，查询当前账户可见的模型，不提交推理内容
pnpm check:kimi
Invoke-RestMethod http://127.0.0.1:18001/health
```

保存后，Agent 下次请求会重新读取配置。切回工作台后会自动刷新「手动模式」或「外部模型」标记。`external` 表示启用了外部调用，密钥权限和余额需要在实际请求时验证。空文件显示 `off`，此时仍可以手工采集、预览和回放。只有自动检查或显式设置 `RA_MODEL_MODE=fixture` 时才使用固定响应。

## 用一笔模拟订单走通流程

1. 在「浏览与采集」点「履约示例」，将左侧模拟版本设为「初始版本」，再点右侧「开始录制」。按顺序操作「待发货 → 北岸直营店 → 2 → 订单尾号 1042 的更多 → 查看详情 → 包裹明细 → 包裹 01」。
2. 点右侧「点选目标」，选择商品行内的「编辑」。用「整组，含新增」确认意图。核对高亮覆盖 CB-201、CH-065、PO-110 三件商品并排除收货信息，再确认发布 V1。
3. 点「体验屏蔽」，尝试商品和收货信息两个「编辑」按钮。关闭屏蔽后可点「保存现场」，独立标注上述三个商品编号，检查脱敏结构并保存。
4. 进入「回放与自愈」，用「手动复验」核对路径并授权。回放占用独立视图，运行期间不能切换到运营页面。只执行七个前置动作，最终目标仅验证。月度检查需要单独授权，到期时仅在回放区执行，错过多个周期只补一次。
5. 返回浏览页，把示例页顶部的「模拟版本」切到「样式改名」再复验，观察本地恢复。同样切到「结构改版」让原定位条件失效。核对对象仍在后分析候选，高亮预览并提交待验证，再授权全路径复验。审核通过后才发布 V2。回退会追加版本，保留历史。切回初始版本再重新采集。
6. 「测试用例集」提供可复位的内置场景和已保存现场。批量报告会区分对象是否一致、原始 CSS、还原结果和耗时。强改版与行内歧义会保留未通过结果，用于检查修复与拒绝误选。模拟版本只影响同一浏览器分区中的履约示例，不修改独立回归场景。

履约站点默认是 `http://127.0.0.1:4173/`。内置测试服务占用的端口发生冲突时，桌面会选择空闲端口。持久任务按来源匹配，若端口改变，请恢复原端口或重新采集。模拟版本切换会刷新页面，建议在录制之前或发布之后操作。

## 可选的全容器部署

日常使用只需上面的 Podman 入口。若希望把 Java 和 Python 一起装入容器，先退出本机工作台，避免占用相同端口。此方案使用单独的数据库和快照卷。安装支持 Linux 容器的 Docker Compose 后，在根目录运行以下命令。

```powershell
.\deploy\compose\initialize.ps1
docker compose -f deploy/compose/compose.yaml config --quiet
docker compose -f deploy/compose/compose.yaml up -d --build --wait
pnpm install --frozen-lockfile
pnpm --filter @re-anchor/desktop exec install-electron
pnpm dev
```

`initialize.ps1` 只补缺失的密钥文件。已有卷继续使用原口令，需妥善保存 `deploy/compose/secrets`。Compose 只向本机发布 Java 端口，MySQL 和 Python 通过内部服务名访问。退出桌面时容器继续运行，使用 `docker compose -f deploy/compose/compose.yaml down` 停止。保留数据库和快照卷。

Compose 同样挂载根目录的 `.secrets/kimi.key`，默认自动检测。固定响应可设 `RA_MODEL_MODE=fixture`，真实调用见 [Agent 说明](re-anchor-agent/README.md)。修改后需重新创建 Agent 容器。模型不可用时仍可手动录制、调整、预览和使用本地匹配。

容器卷的备份和恢复见[维护说明](deploy/compose/BACKUP.md)。备份包含数据库与关联快照，不含浏览器登录态。

## 工程入口

| 目录 | 作用 |
| --- | --- |
| [re-anchor-web](re-anchor-web/README.md) | React、Vite、Ant Design 工作台 |
| [re-anchor-desktop](re-anchor-desktop/README.md) | Electron 主进程、分区、中继、回放控制 |
| [re-anchor-extension](re-anchor-extension/README.md) | 内置 MV3，多文档采集、屏蔽与受控动作 |
| [re-anchor-matcher](re-anchor-matcher/README.md) | 独立 TypeScript SDK，指纹校验、精确匹配和本地恢复 |
| [re-anchor-server](re-anchor-server/README.md) | Spring Boot、MyBatis-Plus、Flyway、MySQL |
| [re-anchor-agent](re-anchor-agent/README.md) | FastAPI、Pydantic AI、结构化模型返回 |
| [re-anchor-testing](re-anchor-testing/README.md) | 合成站点、快照重建与 Playwright 回归 |

## 验证与构建

```powershell
# 首次运行浏览器回归时安装 Playwright Chromium
pnpm --filter @re-anchor/testing exec playwright install chromium
pnpm format:check
pnpm typecheck
pnpm test
pnpm smoke
uv run --directory re-anchor-agent --frozen ruff check app tests
uv run --directory re-anchor-agent --frozen python -m pytest -q
pnpm check:server
.\deploy\start.ps1 -Check
pnpm package:win
node deploy/local.mjs --check-package
```

`pnpm check:server` 在临时 MySQL 上执行 Maven 打包和测试。`-Check` 使用独立临时 MySQL 数据库、浏览器配置和固定模型，跑完整回放、修复和真实桌面界面。`pnpm test` 覆盖五个 TypeScript 工程。`pnpm smoke` 无需后端。`pnpm package:win` 生成未签名的 Windows 便携目录。当前验证环境与限制详见[验收记录](docs/implementation-status.md)。

使用真实业务站点前，请逐条核对授权动作和输入内容。即使有风险提示，前置动作仍可能改变业务数据。结果未决时先到业务系统核实，避免重发。静态样本可能含业务文本和标识，保存前需要人工检查。单机服务没有多用户鉴权，请保留回环地址绑定。
