# Re:Anchor 策略服务

Java 21、Maven 3.9、Spring Boot 3.5、MyBatis-Plus 和 Spring JDBC。桌面端负责实时匹配、预览与屏蔽，Java 管理策略和快照，按需向 Python Agent 转发多模态请求。

## 启动与迁移

开发时优先按[根目录说明](../README.md)使用 Podman MySQL。首次启动会执行 [Flyway V5](src/main/resources/db/migration/V5__policies.sql)，一次性清空旧环境、任务、操作路径、定时计划、历史用例和执行记录。V1 到 V4 只用于核对原数据库的迁移历史。之后重新启动不会清空新策略。

独立部署使用一个名为 `re_anchor` 的 MySQL 8.4 UTF-8 数据库。为业务账户提供该库的建表、迁移和读写权限。在本目录用 PowerShell 执行以下命令，替换本机的口令文件路径。

```powershell
mvn -B -ntp verify
$env:SPRING_DATASOURCE_URL = 'jdbc:mysql://127.0.0.1:3306/re_anchor?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true'
$env:SPRING_DATASOURCE_USERNAME = 'ra_app'
$env:RA_DB_PASSWORD_FILE = 'C:\re-anchor-secrets\db_app'
$env:RA_AGENT_URL = 'http://127.0.0.1:18001'
$env:SERVER_PORT = '18080'
java -jar target/re-anchor-server.jar
```

默认监听 `127.0.0.1:8080`，桌面启动脚本使用 18080。模型密钥只由 Agent 读取。所有业务快照和截图都随数据库备份。旧版快照卷不再挂载。

```powershell
Invoke-RestMethod http://127.0.0.1:18080/health
$headers = @{
  'X-ReAnchor-Client' = 're-anchor-electron'
  'X-Request-Id' = [guid]::NewGuid().ToString()
}
Invoke-RestMethod http://127.0.0.1:18080/api/v1/capabilities -Headers $headers
```

## 业务接口

完整字段和路径见 [OpenAPI](../contracts/server/openapi.json) 和 [桌面通信类型](../contracts/policy.d.ts)。业务接口以 `/api/v1` 为前缀。请求来自本机主进程，写操作还需 `Idempotency-Key`。JSON 上限 16 MiB。分析和命中统计不会将大模型输入写入业务回执。

| 接口 | 行为 |
| --- | --- |
| `GET /studio?envId=…` | 一次返回该环境的策略、规则、目标、待办、用例摘要。日常加载无需快照 |
| `/policies`、`/rules`、`/targets` | 新策略默认停用。规则使用完整 URL 正则。目标独立启停，保留一份当前指纹和 DOM 快照 |
| `POST /captures` | 校验环境、网址规则、修订号及独立快照。整组提交，按用户选择拆分或更新共享范围 |
| `POST /cases`、`PATCH /cases/{id}` | 直接保存成功或失败现场，补充普通样本的预期节点。自愈档案不能补标 |
| `POST /observations` | 按目标和机会标识去重，允许未命中更正为命中。已停用、无统计条件和过时版本的事件跳过 |
| `DELETE /todos/{id}` | 忽略本次异常。再次出现新的连续未命中时可重新产生待办 |
| `POST /analyze` | 同步转发配置对话、采集、修复和 AI 测试请求至 Agent，包含快照与截图，最多等待 90 秒。分析不改动指纹 |
| `POST /targets/{id}/repair` | 用户确认后校验当前修订号，在单一事务内独立保存前后快照、两份指纹及报告，再覆盖当前记录并重置统计 |
| `POST /targets/{id}/recapture` | 手动重采覆盖，不产生自愈用例 |
| `POST /targets/{id}/sample`、`GET /cases/{id}` | 手动保存或查看独立用例，删除来源目标不会删除实验用例 |
| `/reports` | 按环境保存及查看带 SDK 版本号的运行结果 |

统计窗口为最近 10 次满足条件的机会。连续 3 次未命中产生一条待办，连续 3 次命中或确认修复后清除。更新 URL 表达式或出现条件会更换统计基线。待办不触发推理。

## 验证

- 在本目录执行 `mvn -B -ntp verify`，使用独立 H2 运行 Spring 业务测试、V4 到 V5 升级测试和 Spotless 校验。
- 在仓库根目录执行 `pnpm check:server`，使用 Podman 临时 MySQL 8.4。测试库不能指向开发库。
- 测试通过后执行 `node ../contracts/server/export.mjs --from-test`，根据 Spring MockMvc 导出的路径重新生成 OpenAPI，无需启动或升级本机业务库。
