# Re:Anchor 业务服务

Java 21、Maven 3.9、Spring Boot 3.5、MyBatis-Plus 与 Spring JDBC。服务保存已确认指纹、任务版本、授权、回放记录、修复决定和测试用例。浏览器的操作、匹配和高亮由 Electron 执行。Java 只向配置的内部 Agent 地址发送脱敏上下文。

## 启动 MySQL 版本

优先使用仓库根目录的 [Podman 启动脚本](../README.md)，它会创建本地 MySQL、注入凭据，并在独立测试容器上验证构建。只验证后端时，在仓库根目录运行 `pnpm check:server`。

下文适用于自行配置独立 MySQL 的情况。请在本目录使用 PowerShell。首次构建需要访问 Maven Central。

默认 profile 连接 MySQL，服务端口为 8080。创建 UTF-8 业务库和只对该库有建表、迁移及读写权限的账户。应用启动时 Flyway 按顺序执行 [迁移脚本](src/main/resources/db/migration/)，无需单独导入表结构。生产与测试必须使用不同的库。H2 仅用于隔离测试。切换配置不会复制业务数据。

```powershell
mvn -B -ntp verify
$env:SPRING_DATASOURCE_URL = 'jdbc:mysql://127.0.0.1:3306/re_anchor?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true'
$env:SPRING_DATASOURCE_USERNAME = 'ra_app'
$env:RA_DB_PASSWORD_FILE = 'C:\re-anchor-secrets\db_app'
$env:RA_AGENT_URL = 'http://127.0.0.1:18001'
$env:RA_SNAPSHOT_DIR = 'C:\re-anchor-data\snapshots'
$env:SERVER_PORT = '18080'
java -jar target/re-anchor-server.jar
```

口令文件只包含业务账户口令，路径按本机配置替换。也支持 `RA_DB_PASSWORD`。启用默认配置时，程序读入 `RA_DB_PASSWORD_FILE` 的值并去掉结尾换行。无需把模型密钥交给 Java。备份和恢复需要同时包含数据库与快照卷。重新启动时会核对已登记快照，丢失或摘要不一致的用例标记为 `MISSING`，批次会拒绝本次运行。

本例使用桌面端口 18080 和本机 [Agent 服务](../re-anchor-agent/) 的端口 18001。未运行 Agent 时可继续手工采集、发布和复验。另开终端检查服务和 AI 能力。

```powershell
Invoke-RestMethod http://127.0.0.1:18080/health
$headers = @{
  'X-ReAnchor-Client' = 're-anchor-electron'
  'X-Request-Id' = [guid]::NewGuid().ToString()
}
Invoke-RestMethod http://127.0.0.1:18080/api/v1/capabilities -Headers $headers
```

探针返回 `{"status":"UP"}` 表示业务库可访问。能力接口单独返回 `aiAvailable` 与 `mode`。模型不可用时返回 `off`，测试回包为 `fixture`，真实供应商模式为 `external`。用 Ctrl+C 结束服务。

从本目录执行 `docker build -t re-anchor-server:local .` 可构建包含 JRE 21 和健康探针的镜像。镜像内服务监听 8080，探针为 `/app/healthcheck`，容器用户为 10001。使用 Compose 将端口仅映射到 `127.0.0.1:18080:8080`，容器内分别设置数据库地址 `db:3306`、`RA_AGENT_URL=http://agent:8000` 和可写的 `RA_SNAPSHOT_DIR=/data/snapshots`，以只读挂载方式提供数据库口令。首版没有产品登录鉴权，只适用于受信任的本机环境。

## 测试与格式化

[WorkflowsTest](src/test/java/io/reanchor/server/WorkflowsTest.java) 通过 Spring、MockMvc、Flyway 和临时 HTTP Agent 验证业务流程。[AgentProtocolTest](src/test/java/io/reanchor/server/ai/AgentProtocolTest.java) 检查候选引用、范围、重复提交和脱敏边界。测试不需要外部模型密钥。

| 任务 | 在本目录执行 |
| --- | --- |
| 按照 Palantir Java Format 整理 Java 文件 | `mvn -B -ntp spotless:apply` |
| 仅检查格式 | `mvn -B -ntp spotless:check` |
| 运行自动化测试 | `mvn -B -ntp test` |
| 测试、打包并检查全部 Java 格式 | `mvn -B -ntp verify` |

[测试数据库配置](src/test/java/io/reanchor/server/TestDatabase.java) 默认使用进程内 H2，快照保存在 `target/test-snapshots`。测试连接优先于工作机的 `SPRING_DATASOURCE_*` 设置。数据库回归应再使用独立的空 MySQL 8.4 库执行一次。下面的命令只对本次 Maven 生效，请按实际情况替换端口、专用测试库、账号和口令文件路径。

```powershell
mvn -B -ntp test '-Dra.test.url=jdbc:mysql://127.0.0.1:3306/re_anchor_test?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&allowPublicKeyRetrieval=true&sslMode=PREFERRED' '-Dra.test.username=ra_test' '-Dra.test.passwordFile=C:\re-anchor-secrets\db_test'
```

也可使用 `RA_TEST_URL`、`RA_TEST_USERNAME`、`RA_TEST_PASSWORD_FILE`。测试会写入数据、修改执行槽并保留记录。请仅授权测试账号访问测试库。程序拒绝默认业务库名 `re_anchor` 和与当前工作机 JDBC URL 完全相同的地址。

手动联调需要临时 H2 时，在未设置业务库连接、口令和快照环境变量的独立终端显式启用 `test-local`。先通过 `verify` 生成可执行包。

```powershell
java -jar target/re-anchor-server.jar --spring.profiles.active=test-local
```

此模式默认监听 `127.0.0.1:18080`，Agent 默认地址为 `http://127.0.0.1:18001`。数据库文件和快照都在 `target/test-local/` 下，清理构建产物时会丢失。该模式仅供测试。日常启动使用上文的 MySQL 默认配置。

套件覆盖草稿证据失效、版本冲突和回退、单次授权、暂停互斥、重复发出意图、未知结果人工复核、月末锚点和多期合并、修复复验与采纳、快照与批次冻结、模型返回关联和取消，以及跨站来源拒绝。桌面端对真实 DOM 与后置条件的验证需要另跑 Electron 联测。

## 代码导航

| 业务入口 | 阅读顺序 |
| --- | --- |
| 写入和并发控制 | `infra/HttpBoundary` 检查来源和请求头，`Commands` 在同一事务里锁定执行槽、核对幂等键、执行业务并保存回执 |
| 采集与发布 | `revision/Drafts` 校验草稿和预览凭据，`Fingerprint` 校验结构，`Coverage` 检查整组证据，`Revisions` 追加不可变版本 |
| 授权和定时检查 | `scheduler/Grants` 发放、撤销、消耗授权，`Planner` 合并到期任务，`CalendarPlan` 计算日历周期 |
| 执行回放 | `replay/BrowserControl` 处理心跳和重启恢复，`Execution` 控制状态转换，`StepJournal` 记录动作，`RunCompletion` 核验结束条件，`RunRecords` 读取历史 |
| 自愈 | `healing/RepairPolicy` 限定可修复故障和候选变更，`Repairs` 负责提案、复验和采纳 |
| AI | `ai/Jobs` 保存任务，`JobBaseline` 核对任务版本，`AgentProtocol` 校验证据，`AgentWorker` 在事务提交后调用 `AgentClient` |
| 测试用例 | `testcase/Cases` 管理版本，`Snapshots` 存取现场快照，`Suites` 冻结批次并比较独立答案 |

## 接口与运行语义

- [OpenAPI 3.1](../contracts/server/openapi.json) 列出了接口、请求体、返回值和错误结构。服务运行时从仓库根目录执行 `node contracts/server/export.mjs` 可按 Spring 路由重新生成。设置 `RA_API_PORT` 可覆盖导出脚本默认端口。脚本会检查新增、移除的路由以及请求体是否存在。
- 每次请求都要携带固定客户端头及新的 `X-Request-Id`，写入另带 `Idempotency-Key`。同一逻辑请求重试保留幂等键，使用新请求标识。相同键和参数返回既有结果并附 `replayed:true`，参数不同返回 `IDEMPOTENCY_CONFLICT`。同一操作名称对应契约里的 `operationId`。写请求使用 `application/json`，无参数 POST 发送 `{}`。
- `POST /tasks/new/revisions` 支持在一个事务内保存草稿、成功预览和首版。分步编辑可先保存 `/drafts`，提交同版候选的预览凭据，再发布。已有任务需要当前父版本。旧修订只读，回退也会追加版本。页面发生变化后由宿主重新预览，Java 校验候选摘要、草稿版本和上报的文档身份。
- 进入回放工作区后定期发送会话心跳。服务每 30 秒扫描到期项，进入回放区和读取待办时也会复查。到期只登记任务，无法替客户端打开网页。默认失联阈值 120 秒，可通过 `RA_LEASE_SECONDS` 配置。
- 只有首个成功的 `DISPATCH_INTENT` 且 `dispatchAllowed=true` 可取得本次动作许可。之后依次写入 `SENT` 和 `VERIFIED`。若丢失回执，终止后保持 `OUTCOME_UNKNOWN`。服务重启会检查最后一步。新客户端可进入回放界面人工核对并确认 `REVIEWED`，此前不能再领取或重发动作。
- AI 只分析候选。L1 恢复、对象缺失和环境故障不会自动修改基线。修复要明确临时授权、完整重走路径、通过目标验证并由用户决定。接受时再次检查生效版本。历史集合差异由独立测试用例报告呈现。
- 快照使用无脚本静态树，限制 512 KiB、2,000 个节点和 40 层深度。列表和写入返回快照摘要，完整内容由 `GET /cases/{id}`、`GET /suites/{id}` 读取。服务按冻结版本的独立答案计算漏选、误选和重复，跳过结果使用 `actual:null`。
