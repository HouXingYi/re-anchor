# Python AI 服务

在本目录运行 `uv sync --frozen`，再运行 `uv run --frozen python -m uvicorn app.main:app --host 127.0.0.1 --port 18001 --no-access-log`。Java 本地配置通过此地址访问 Agent。HTTP 服务只有健康检查和分析接口。输入输出定义见 [OpenAPI](../contracts/agent/openapi.json)。

| RA_MODEL_MODE | 行为 |
| --- | --- |
| `off` | 独立进程和 Compose 的默认值。模型分析不可用，桌面仍能手工采集和验证。 |
| `fixture` | 固定响应，用于开发和自动化测试。不会向模型供应商发送请求。 |
| `external` | 通过 Pydantic AI Slim 的 OpenAI Chat 模型适配器请求外部服务。需要另行配置模型和密钥。 |

真实调用需同时配置 `RA_MODEL_PROVIDER=openai`、`RA_MODEL_ID` 以及 `RA_MODEL_KEY_FILE`。模型应支持结构化工具输出。密钥仅存于本机 UTF-8 纯文本文件，勿放入源码、请求或日志。Compose 已把 `deploy/compose/secrets/model_key` 关联至容器中的密钥路径。外部推理可能产生费用，配置前需确认业务资料可发往外部服务。

四个操作分别处理意图建议、候选排序、路径风险和异常修复。只传递有限文字、特征种类、候选引用和动作摘要。扩展从本地证据生成可执行的选择器与指纹，模型只能返回给定引用。人工修改的 CSS 也必须重新验证。候选不足时要求补充证据。Agent 不访问业务数据库，不持有浏览器会话和执行权。

测试命令为 `uv run --frozen python -m pytest -q`。供应商适配测试使用内存 HTTP 模拟，不需要密钥。修改接口后用 `uv run --frozen python ../contracts/agent/export.py` 同步契约。
