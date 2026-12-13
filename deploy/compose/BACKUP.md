# 本机备份与异卷恢复

在本目录使用 **PowerShell 7.3 或更新版本**。需要本机 Linux 容器、Docker Compose v2，以及已经完成初始化的 `db`、`server` 和 `agent` 三个容器。不要在其他主机的 Docker context 中执行。首次实际使用前，先以可丢弃样本在独立机器或环境演练恢复。

## 备份

退出桌面客户端，先处理暂停、失联或未决的页面动作。维护窗口期间请停掉其他直接写库、执行 DDL 或改动快照文件的工具，并避免并行启动或升级服务。备份目标应是仓库和卷以外的**新目录**。同一时间只运行一份维护脚本。

```powershell
$backup = Join-Path $HOME ('ReAnchorBackups/' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
./backup.ps1 -OutDirectory $backup -KeepStopped
./restore.ps1 -BackupDirectory $backup -VerifyOnly
```

- 默认源项目为 `re-anchor`。自定义过项目名时传 `-ProjectName`。开始和停写后各检查一次执行槽。保持数据库运行，停止唯一业务写入服务 `server`。未指定 `-KeepStopped` 时会在结束或异常退出时尝试恢复原本正在运行的服务。
- 在同一停写窗口用 `mysqldump --single-transaction --quick --no-tablespaces` 导出完整的 `re_anchor` 库，包含 Flyway 历史。通过 Docker 原样复制 SQL 和数据库引用的快照文件，避免文本重定向改变编码。SQL 临时文件只在数据库容器内创建，退出时尝试清理。
- 只有生成 `manifest.json` 且 `-VerifyOnly` 通过的批次才可使用。清单记录镜像标签与本机镜像 ID、数据库迁移版本、SQL 的 SHA-256 和快照内容摘要。独立校验不访问 Docker，也无法证明 SQL 可导入或备份来自可信来源。备份失败请保留现场并改用新目录重试。
- SQL 和快照可能含业务资料，应使用受限目录和加密存储。镜像、密钥、桌面分区和业务登录均不包含在批次中。另行保管对应镜像与配置。脚本只在数据库容器内读取已挂载的业务账户口令，命令行无需提供口令。

## 恢复到全新项目

准备与备份一致的镜像。先用 `./initialize.ps1` 准备目标环境所需的配置文件，已有密钥会保留。新库会按当前配置建立应用账户，原实例若仍存在不要更改其凭据。镜像校验针对本机镜像 ID，换架构或重新构建的镜像可能无法通过。

```powershell
$target = 're-anchor-restore-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
./restore.ps1 -BackupDirectory $backup -ProjectName $target
docker compose -p $target ps
```

恢复前核对内容摘要、镜像 ID、项目标签和预期的两个新卷名。脚本拒绝原项目及已存在的容器、网络或卷。只启动新项目数据库，验证挂载和空库状态后，通过临时服务容器从只读目录复制快照并逐文件校验。导入前再次核对 SQL 摘要和空库状态，完成后比较 Flyway 版本和快照摘要清单，并显示修订、授权、待办、快照条数。任何步骤失败都保留新项目供检查。重试须使用另一个新项目名。脚本不会删除原卷或新卷。

## 切换和回退

确认原服务停写、18080 端口已释放，再启动目标项目。先保持桌面工作区在浏览状态，确认协议、环境分区、版本、授权、快照、待执行项及一条固定用例。缺少原浏览器分区时先恢复登录和参数引用，核对前不进入回放区。

```powershell
docker compose -p $target up -d --no-build --pull never --wait
Invoke-RestMethod http://127.0.0.1:18080/health
```

切回原项目时，先停止新项目，再启动原项目。两边的后续写入不会自动合并。以下命令假设原项目名未改动。

```powershell
docker compose -p $target stop
docker compose -p re-anchor up -d --no-build --pull never --wait
```
