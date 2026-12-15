# 多模态分析服务

Python 3.11–3.13，FastAPI、Pydantic AI 和 OpenAI 兼容客户端。在本目录执行 `uv sync --frozen`，再执行 `uv run uvicorn app.main:app --host 127.0.0.1 --port 18001 --no-access-log`。日常开发可直接从项目根目录运行 `pnpm local`。

- `GET /health` 返回模式、模型和服务状态，不返回密钥。
- `POST /analyze` 的 configure 操作接收当前配置、最多 12 条对话、最多 300 个页面候选及视口图。返回目标分组、局部更新、澄清或未找到。模型只能引用本次页面编号，指纹由客户端生成并验证。
- 同一接口兼容 capture、repair 或 test。repair 和 test 必须携带 before。返回意图、候选编号、URL 正则、出现条件、匹配模式、解释、风险、建议分和可能的追问。Agent 没有数据库写权限或浏览器控制权限。
- 默认按 `.secrets/kimi.key` 的内容决定是否启用外部分析。可通过 `RA_MODEL_KEY_FILE` 指定密钥文件。模型由本机配置选择。显式 `RA_MODEL_MODE=off` 关闭，`fixture` 使用本地固定建议。
- 请求上限 16 MiB。截图为本地 JPEG 或 PNG 数据。页面文字和 HTML 是不可信的证据。外部调用会发送可见的业务图像，禁止将访问密钥写进测试日志或仓库。
- 执行 `uv run pytest -q` 和 `uv run ruff check app tests`。测试使用 HTTP 模拟传输校验多模态消息和结构化输出，不需要密钥。接口变动后执行 `uv run python ../contracts/agent/export.py`。
