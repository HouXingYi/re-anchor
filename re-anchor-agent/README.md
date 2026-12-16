# 多模态分析服务

Python 3.11–3.13，FastAPI、Pydantic AI 和 OpenAI 兼容客户端。在本目录执行 `uv sync --frozen`，再执行 `uv run uvicorn app.main:app --host 127.0.0.1 --port 18001 --no-access-log`。日常开发可直接从项目根目录运行 `pnpm local`。

- `GET /health` 返回模式、模型和服务状态，不返回密钥。
- 外部调用建立连接的单次预算为 6 秒。只有确认推理请求还没有发出且遇到临时连接故障时，才重连一次。证书、域名解析、请求已发出后的超时以及 HTTP 错误均不重发。回执中的 `connectionRetries` 记录重连次数，`networkError` 只包含错误类别。
- `POST /analyze` 的 configure 操作接收当前配置、最多 12 条对话、最多 300 个页面候选及视口图。返回目标分组、局部更新、澄清或未找到。模型只能引用本次页面编号，指纹由客户端生成并验证。
- 候选中的 `kind="region"` 标识整块区域，`parentId` 关联当前索引内的上级区域。页面主栏、侧栏、分类栏和内部控件可以分别选择。只选择内部按钮时不应扩大到整个父级。
- 有歧义时返回 `status="clarify"` 和简短的 `question`。若有两到三个可区分的候选，`choices` 中每项包含本轮元素的 `id` 和可见特征描述 `label`。只展示描述，澄清期间不修改草稿。例如顶部同时有搜索栏和分类栏时，先问要哪一排。用户回答“下面那排”后，按对话和本轮页面重新定位。
- 客户端可以用新的索引和 `correction` 重新查找一次。反馈包含原因和未通过验证的组名。Agent 只接受本次编号，重新查找时只建议完整目标分组或返回澄清和未找到。每次请求最多调用一次模型，Agent 不自行循环调用。
- 同一接口兼容 capture、repair 或 test。repair 和 test 必须携带 before。返回意图、候选编号、URL 正则、出现条件、匹配模式、解释、风险、建议分和可能的追问。Agent 没有数据库写权限或浏览器控制权限。
- 默认按 `.secrets/kimi.key` 的内容决定是否启用外部分析。可通过 `RA_MODEL_KEY_FILE` 指定密钥文件。模型由本机配置选择。显式 `RA_MODEL_MODE=off` 关闭，`fixture` 使用本地固定建议。
- 请求上限 16 MiB。截图为本地 JPEG 或 PNG 数据。页面文字和 HTML 是不可信的证据。外部调用会发送可见的业务图像，禁止将访问密钥写进测试日志或仓库。
- 执行 `uv run pytest -q` 和 `uv run ruff check app tests`。测试使用 HTTP 模拟传输校验多模态消息和结构化输出，不需要密钥。接口变动后执行 `uv run python ../contracts/agent/export.py`。
