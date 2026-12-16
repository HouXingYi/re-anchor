# Re:Anchor 协议索引

昵称登录通过专用 IPC 完成。`account.current` 返回当前账号或空值，`account.login` 接受 `{name}` 并返回 `{id,name}`，`account.logout` 注销当前会话，`account.expired` 通知工作台清除账号状态。主进程独立调用 `POST /api/v1/login`、`GET /api/v1/me` 和 `POST /api/v1/logout`，业务请求携带 Bearer 令牌，工作台拿不到令牌。

开发重启时 `view.resume` 返回 `{env,url}` 或空值。`view.recent` 按环境读取本机最后访问的网页，`view.environment` 在切换时释放旧环境的网页。收藏通过 `/api/v1/bookmarks` 保存到当前账号。地址栏使用网址的 SHA-256 摘要查询收藏状态。

| 文件 | 作用 |
| --- | --- |
| [policy.d.ts](policy.d.ts) | 工作台、桌面、访问策略和 AI 建议的数据结构。注释中的业务路径相对于 /api/v1 |
| [relay.d.ts](relay.d.ts) | 扩展中继事件和文档标识 |
| [fingerprint/v1.schema.json](fingerprint/v1.schema.json) | SDK 与服务端共用的指纹 JSON 结构。格式版本 1，匹配策略 dom-v1 |
| [server/openapi.json](server/openapi.json) | Spring Boot 接口、请求头、写入幂等键和错误响应 |
| [agent/openapi.json](agent/openapi.json) | Python 结构化分析请求和响应 |

仅工作台主文档可以通过受限 IPC 操作主进程。网页不持有密钥、Java 写接口或 Python 客户端。策略启用时由宿主按完整网址筛选，`policy.apply` 只携带适用目标。主进程接收 `policy.observation` 并提交机会统计。修复建议必须重新预览并确认，才进入覆盖事务。

区域候选使用 `kind=region` 和同轮 `parentId`。歧义时 `clarify.choices` 提供临时编号及标签。悬停通过 `capture.hint` 显示轮廓，明确选择通过 `capture.choose` 在原文档重新验证。只有文本标签可进入后续消息。定位未通过时至多追加一轮带 `correction` 的分析。

组合区域使用一条 `target.cardinality=many` 指纹。`target.layoutGroup` 记录同一 `region` 内参照元素的 `anchorCss`、卡片相对方向 `side`（left 或 right）和行列数 `rows`、`columns`（各 2 至 6）。浏览器核对完整布局后，默认选择整块。可选的 `row`、`column` 从 1 开始计数，不能超出对应维度。单独指定时选择整行或整列，同时指定时只选择交叉位置的卡片。

一次对话通过 `capture.assist` 获取结构化建议，只有确认才通过 `POST /api/v1/captures` 提交整组配置。静态用例由 `POST /api/v1/cases` 独立保存，补标使用 `PATCH /api/v1/cases/{id}`。

更新接口后，先在 Agent 目录执行 `uv run --frozen python ../contracts/agent/export.py`。运行 `pnpm check:server` 后于根目录执行 `node contracts/server/export.mjs --from-test`。

分析成功或失败时可携带 `X-RA-Trace` 回执，Base64URL JSON 上限 5120 字符。字段见 [ModelCall 和 TraceEntry](policy.d.ts)。桌面编号仅用于关联本地验证反馈，不等于模型服务的请求 ID。
