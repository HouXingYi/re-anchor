# Re:Anchor 业务服务

Java 21、Maven 3.9、Spring Boot 3.5、MyBatis-Plus 与 Spring JDBC。服务保存已确认指纹、任务版本、授权、回放记录、修复决定和测试用例。浏览器的操作、匹配和高亮由 Electron 执行。Java 只向配置的内部 Agent 地址发送脱敏上下文。

## 不用 Docker 在本机运行

在本目录使用 PowerShell 执行以下命令。首次构建需要访问 Maven Central。

```powershell
java -version
mvn -version
mvn -B -ntp test
mvn spring-boot:run '-Dspring-boot.run.profiles=local'
```

`local` 使用 H2 文件数据库 `./data/local.mv.db`，默认监听 `127.0.0.1:18080`。多个服务不能同时打开同一个 H2 文件。Agent 默认地址为 `http://127.0.0.1:18001`。未运行 Agent 时仍可手工采集、发布和复验。启动方式见 [Agent 工程](../re-anchor-agent/)。使用 `fixture` 模式可在不调用外部模型的情况下验证往返协议。

另开终端检查探针和协议。

```powershell
Invoke-RestMethod http://127.0.0.1:18080/health
$headers = @{
  'X-ReAnchor-Client' = 're-anchor-electron'
  'X-Request-Id' = [guid]::NewGuid().ToString()
}
Invoke-RestMethod http://127.0.0.1:18080/api/v1/capabilities -Headers $headers
```

探针返回 `{"status":"UP"}` 表示业务库可访问。能力接口单独返回 `aiAvailable` 与 `mode`。模型不可用时返回 `off`，测试回包为 `fixture`，真实供应商模式为 `external`。用 Ctrl+C 结束服务。H2 文件与现场快照保留在数据目录。

## 使用 MySQL 8.4

默认 profile 连接 MySQL，服务端口为 8080。创建 UTF-8 业务库和只对该库有建表、迁移及读写权限的账户。应用启动时 Flyway 按顺序执行 [迁移脚本](src/main/resources/db/migration/)，无需单独导入表结构。生产与测试必须使用不同的库。H2 仅用于开发和测试，切换 profile 不会复制业务数据。

```powershell
mvn -B -ntp package
$env:SPRING_DATASOURCE_URL = 'jdbc:mysql://127.0.0.1:3306/re_anchor?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true'
$env:SPRING_DATASOURCE_USERNAME = 'ra_app'
$env:RA_DB_PASSWORD_FILE = 'C:\re-anchor-secrets\db_app'
$env:RA_AGENT_URL = 'http://127.0.0.1:18001'
$env:RA_SNAPSHOT_DIR = 'C:\re-anchor-data\snapshots'
$env:SERVER_PORT = '18080'
java -jar target/re-anchor-server.jar
```

口令文件只包含业务账户口令，路径按本机配置替换。也支持 `RA_DB_PASSWORD`。启用默认配置时，程序读入 `RA_DB_PASSWORD_FILE` 的值并去掉结尾换行。无需把模型密钥交给 Java。备份和恢复需要同时包含数据库与快照卷。重新启动时会核对已登记快照，丢失或摘要不一致的用例标记为 `MISSING`，批次会拒绝本次运行。

从本目录执行 `docker build -t re-anchor-server:local .` 可构建包含 JRE 21 和健康探针的镜像。镜像内服务监听 8080，探针为 `/app/healthcheck`，容器用户为 10001。使用 Compose 将端口仅映射到 `127.0.0.1:18080:8080`，容器内分别设置数据库地址 `db:3306`、`RA_AGENT_URL=http://agent:8000` 和可写的 `RA_SNAPSHOT_DIR=/data/snapshots`，以只读挂载方式提供数据库口令。首版没有产品登录鉴权，只适用于受信任的本机环境。

## 验证

[WorkflowsTest](src/test/java/io/reanchor/server/WorkflowsTest.java) 使用完整 Spring 上下文、MockMvc、真实迁移和临时本机 HTTP Agent，不要求外部模型密钥。默认 `mvn test` 使用进程内 H2。以下命令让同一套测试连接隔离的空 MySQL 库。测试会修改执行槽并保留测试数据，切勿使用工作库。

```powershell
$env:RA_TEST_URL = 'jdbc:mysql://127.0.0.1:3306/re_anchor_test?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true'
$env:RA_TEST_USERNAME = 'ra_test'
$env:RA_TEST_PASSWORD = (Get-Content -Raw -LiteralPath 'C:\re-anchor-secrets\db_test').TrimEnd()
$env:RA_TEST_JSON_TYPE = 'JSON'
$env:RA_TEST_IDENTIFIER_TYPE = 'VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin'
mvn -B -ntp test
```

重点覆盖草稿证据失效、版本冲突和回退、单次授权、暂停互斥、重复发出意图、未知结果人工复核、月末锚点和多期合并、修复复验与采纳、快照与批次冻结、模型返回关联和取消，以及跨站来源拒绝。桌面端对真实 DOM 与后置条件的验证需要另跑 Electron 联测。

## 接口与运行语义

- [OpenAPI 3.1](../contracts/server/openapi.json) 列出了接口、请求体、返回值和错误结构。服务运行时从仓库根目录执行 `node contracts/server/export.mjs` 可按 Spring 路由重新生成。设置 `RA_API_PORT` 可覆盖导出脚本默认端口。脚本会检查新增、移除的路由以及请求体是否存在。
- 每次请求都要携带固定客户端头及新的 `X-Request-Id`，写入另带 `Idempotency-Key`。同一逻辑请求重试保留幂等键，使用新请求标识。相同键和参数返回既有结果并附 `replayed:true`，参数不同返回 `IDEMPOTENCY_CONFLICT`。同一操作名称对应契约里的 `operationId`。写请求使用 `application/json`，无参数 POST 发送 `{}`。
- `POST /tasks/new/revisions` 支持在一个事务内保存草稿、成功预览和首版。分步编辑可先保存 `/drafts`，提交同版候选的预览凭据，再发布。已有任务需要当前父版本。旧修订只读，回退也会追加版本。页面发生变化后由宿主重新预览，Java 校验候选摘要、草稿版本和上报的文档身份。
- 进入回放工作区后定期发送会话心跳。服务每 30 秒扫描到期项，进入回放区和读取待办时也会复查。到期只登记任务，无法替客户端打开网页。默认失联阈值 120 秒，可通过 `RA_LEASE_SECONDS` 配置。
- 只有首个成功的 `DISPATCH_INTENT` 且 `dispatchAllowed=true` 可取得本次动作许可。之后依次写入 `SENT` 和 `VERIFIED`。若丢失回执，终止后保持 `OUTCOME_UNKNOWN`。服务重启会检查最后一步。新客户端可进入回放界面人工核对并确认 `REVIEWED`，此前不能再领取或重发动作。
- AI 只分析候选。L1 恢复、对象缺失和环境故障不会自动修改基线。修复要明确临时授权、完整重走路径、通过目标验证并由用户决定。接受时再次检查生效版本。历史集合差异由独立测试用例报告呈现。
- 快照使用无脚本静态树，限制 512 KiB、2,000 个节点和 40 层深度。列表和写入返回快照摘要，完整内容由 `GET /cases/{id}`、`GET /suites/{id}` 读取。服务按冻结版本的独立答案计算漏选、误选和重复，跳过结果使用 `actual:null`。
