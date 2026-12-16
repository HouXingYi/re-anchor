# Re:Anchor 策略服务

Java 21、Maven 3.9、Spring Boot 3.5、MyBatis-Plus 和 Spring JDBC。桌面端负责实时匹配、预览与屏蔽，Java 管理策略和快照，按需向 Python Agent 转发多模态请求。

## 启动与迁移

开发时优先按[根目录说明](../README.md)使用 Podman MySQL。Maven 的 `dev` 配置将开发编译结果放到 `target/dev`，与正式构建和测试产物分开。

**升级前备份数据库。** [Flyway V6](src/main/resources/db/migration/V6__accounts.sql) 新增用户及会话表，把 V5 已有环境、策略、快照、用例、报告和命令回执归入固定昵称 **本地用户**。原环境 ID 保持不变。首次登录其他昵称会创建独立账号。更早的 V1 到 V4 数据库仍会先执行 [V5 迁移](src/main/resources/db/migration/V5__policies.sql)，该步骤一次性清空录制回放时期的旧业务数据。

[Flyway V7](src/main/resources/db/migration/V7__bookmarks.sql) 增加账号收藏，并给已有账号预置一条可移除的 B 站快捷方式。收藏按当前账号分页查询，同一账号内相同网址只保留一条。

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

默认监听 `127.0.0.1:8080`，桌面启动脚本使用 18080。模型密钥只由 Agent 读取。所有业务快照和截图都随数据库备份。

## 昵称与集中部署

首次输入昵称会创建账号，再次输入同一昵称进入该账号。服务端按 Unicode NFKC 规范化、去掉首尾空白、忽略大小写后确定唯一性，并保留首次创建时的大小写。昵称长度为 1 到 32 个 Unicode 码点。**任何知道昵称的人都能进入对应账号**，仅适合可信用户和内网试用。

客户端向 Java 服务登录。每次登录产生独立会话，有效期 30 天，数据库只保存令牌摘要。服务端根据会话确定账号，按环境归属核对策略、规则、目标、快照、统计、待办、用例及报告。命令回执按账号隔离。无有效会话时业务接口返回 401，其他账号的资源按不存在处理，跨账号的观察事件返回 `recorded=false`。

集中部署时建议由内网 HTTPS 反向代理转发到回环接口，只向授权的客户端开放入口，MySQL 和 Agent 保持在服务网络内。如代理保留原始 Host，可设置 `RA_ALLOWED_HOSTS=anchor.example.internal` 追加允许的主机名，多个主机名用逗号分隔，不含协议、端口和路径。该变量不改变监听地址，来源校验仍拒绝浏览器网页直接发起的请求。

以下示例会创建或进入一个测试昵称并注销刚申请的会话。

```powershell
Invoke-RestMethod http://127.0.0.1:18080/health
$headers = @{
  'X-ReAnchor-Client' = 're-anchor-electron'
  'X-Request-Id' = [guid]::NewGuid().ToString()
}
$base = 'http://127.0.0.1:18080/api/v1'
$headers['Idempotency-Key'] = [guid]::NewGuid().ToString()
$session = Invoke-RestMethod "$base/login" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"name":"dev-example"}'
$headers['Authorization'] = "Bearer $($session.token)"
try {
    $headers['X-Request-Id'] = [guid]::NewGuid().ToString()
    Invoke-RestMethod "$base/capabilities" -Headers $headers
} finally {
    $headers['X-Request-Id'] = [guid]::NewGuid().ToString()
    $headers['Idempotency-Key'] = [guid]::NewGuid().ToString()
    Invoke-RestMethod "$base/logout" -Method Post -Headers $headers -ContentType 'application/json' -Body '{}'
    Remove-Variable headers,session
}
```

## 业务接口

完整字段和路径见 [OpenAPI](../contracts/server/openapi.json) 和 [桌面通信类型](../contracts/policy.d.ts)。业务接口以 `/api/v1` 为前缀。桌面主进程发送请求，写操作还需 `Idempotency-Key`。JSON 上限 16 MiB。分析和命中统计不会将大模型输入写入业务回执。

| 接口 | 行为 |
| --- | --- |
| `POST /login` | 传入 `{"name":"昵称"}` 获取 `id`、`name` 和 `token` |
| `GET /me`、`POST /logout` | 使用 `Authorization: Bearer <token>` 查看当前账号或注销当前会话 |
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

- 在本目录执行 `mvn -B -ntp verify`，使用独立 H2 运行 Spring 业务测试、V4 到 V6 升级、昵称并发登录、会话失效、跨账号读写隔离测试和 Spotless 校验。
- 在仓库根目录执行 `pnpm check:server`，使用 Podman 临时 MySQL 8.4。测试库不能指向开发库。
- 测试通过后执行 `node ../contracts/server/export.mjs --from-test`，根据 Spring MockMvc 导出的路径重新生成 OpenAPI，无需启动或升级本机业务库。
