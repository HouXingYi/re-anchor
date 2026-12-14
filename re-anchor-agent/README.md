# Python AI 服务

## 本机配置

启动项目后，将 Kimi 国内开放平台的 API Key 单独一行保存到根目录 `.secrets/kimi.key`。保存为 UTF-8，去掉引号、变量名和 Bearer 前缀。密钥不进入 Git、工作台或 Java 配置。请勿把密钥放在聊天、截图或日志里。真实调用会发送脱敏后的上下文，并可能产生费用。

默认使用 [Kimi K3.1 Pro](https://platform.kimi.com/docs/guide/kimi-k3-1-pro-quickstart) 和 `https://api.moonshot.cn/v1/chat/completions`。`app/provider.py` 通过 Pydantic AI 的兼容客户端发送严格 JSON Schema，并设置 `reasoning_effort=low`。模型请求超时为 25 秒，单轮分析上限为 30 秒，调用失败时不会自动重发。实时匹配不调用大模型。

| RA_MODEL_MODE | 行为 |
| --- | --- |
| `auto` | 默认。每次检查和分析重新加载配置，密钥为空、不可读或格式明显有误时返回 `off`。 |
| `off` | 明确停用，即使存在密钥也不会调用模型。 |
| `fixture` | 固定响应，供自动化测试。不会读取密钥或请求外部模型。 |
| `external` | 请求外部模型，缺少密钥时仍返回 `off`。 |

`GET /health` 返回服务状态、供应商、模型和实际模式，不验证账户或消耗额度。独立运行时可以用 `RA_MODEL_KEY_FILE` 指定密钥文件绝对路径，用 `RA_MODEL_ID` 调整模型。Podman 本地启动器和 Compose 都使用根目录的 Kimi 文件。Compose 通过 `/run/secrets/model_key` 挂载，替换文件后应重建 Agent 容器。

## 代码路径

请求从 `app/main.py` 进入，`models.py` 定义输入与输出。`service.py` 先调用 `privacy.py` 收紧证据范围，再根据 `config.py` 选择 `provider.py` 或 `fixture.py`，最后校验候选引用、范围与业务对象。Java 只能采纳通过校验的结构化结果。

四个操作分别处理意图建议、候选排序、路径风险和异常修复。只传递有限文字、特征种类、候选引用和动作摘要。扩展从本地证据生成可执行的选择器与指纹，模型只能返回给定引用。人工修改的 CSS 也必须重新验证。候选不足时要求补充证据。Agent 不访问业务数据库，不持有浏览器会话和执行权。

## 独立调试

在仓库根目录执行 `pnpm check:kimi` 检查密钥是否能读取目标模型列表。该命令只向 Kimi 提交一次模型列表查询，不发送推理请求、页面文本或测试样本。模型列表无法证明推理额度充足。

在本目录运行 `uv sync --frozen`，再运行 `uv run --frozen python -m uvicorn app.main:app --host 127.0.0.1 --port 18001 --no-access-log`。Java 本地配置通过此地址访问 Agent。HTTP 服务只有健康检查和分析接口。输入输出定义见 [OpenAPI](../contracts/agent/openapi.json)。

测试命令为 `uv run --frozen python -m pytest -q`。供应商适配测试使用内存 HTTP 模拟，不需要密钥。修改接口后用 `uv run --frozen python ../contracts/agent/export.py` 同步契约。
