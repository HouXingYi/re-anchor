"""基础设施核心包（core）。

本包集中存放与 HTTP 路由解耦的基础能力，供 `app.api`、`app.services` 与 `app.cli` 共用：
- `config.py`：本地模型供应商、端点、模型名与密钥文件的安全加载。
- `trace.py`：单次推理请求的轻量级状态追踪与 `X-RA-Trace` 响应头编码。
"""
