# V5 至 V8 策略数据库备份与恢复

V6 还会备份账号和数据归属，不迁移登录会话。恢复后需要重新输入昵称。V5 升级后原有数据归「本地用户」。
V7 还会备份按账号保存的常用网站。V8 记录账号主工作区，沿用原策略、快照和历史表。各设备的上次浏览记录由客户端保存在本机。

此目录适用于 Docker Compose v2 的独立部署，和开发时使用的 Podman 单库分开。请使用 PowerShell 7.3 或更新版本，确认 Docker context 指向本机。V5 的策略、指纹、DOM 快照、两种截图、待办、自愈对照用例和报告均存入 MySQL。部署只需 `mysql_data` 一个持久卷。

## 备份

退出桌面端，暂停其他对 `re_anchor` 的写入或结构调整，避免并发运行维护脚本。备份目录必须是仓库以外的新目录。备份文件包含页面原文和截图，按敏感数据保管。数据库口令、模型密钥、浏览器分区与镜像需要独立保管。

```powershell
$backup = Join-Path $HOME ('ReAnchorBackups/' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
./backup.ps1 -OutDirectory $backup -KeepStopped
./restore.ps1 -BackupDirectory $backup -VerifyOnly
```

脚本会检查现有 `db`、`server`、`agent` 容器，暂停业务服务并校验迁移版本。默认项目名为 `re-anchor`，可通过 `-ProjectName` 指定。数据库继续运行。未传 `-KeepStopped` 时脚本结束后会尝试恢复原本运行的服务。

SQL 导出使用一致性事务和二进制十六进制编码。数据库容器内的临时文件会在退出时清理。成功的备份包含 `re_anchor.sql` 以及记录镜像、迁移版本、业务表行数和 SQL SHA-256 的 `manifest.json`。离线校验接受格式 2 和 V5 至 V8 业务库，校验文件一致性，不运行 Docker。只从可信来源恢复。

## 恢复到新项目

先用 `./initialize.ps1` 准备配置，已有密钥会保留。准备与清单镜像 ID 一致的本机镜像。目标项目不能是原项目，也不能已有容器、网络或数据库卷。

```powershell
$target = 're-anchor-restore-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
./restore.ps1 -BackupDirectory $backup -ProjectName $target
docker compose -p $target ps
```

恢复脚本只启动新项目数据库。它核对空库、新卷、镜像和 SQL 摘要，导入后检查 Flyway 版本和业务表行数，包括指纹与快照数量是否一致。发生错误会保留新项目供排查，重试请使用新的项目名。恢复结束后业务服务仍处于停止状态。

## 切换和回退

确认原项目停写并释放 18080 端口后启动目标项目。抽查一个策略的 URL 规则、目标截图、出现条件和自愈对照用例。浏览器分区需要单独恢复或重新登录。

```powershell
docker compose -p $target up -d --no-build --pull never --wait
Invoke-RestMethod http://127.0.0.1:18080/health
```

切回时先停止新项目，再启动原项目。两边后续写入不会自动合并。

```powershell
docker compose -p $target stop
docker compose -p re-anchor up -d --no-build --pull never --wait
```
