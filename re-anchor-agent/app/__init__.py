"""Re:Anchor 无状态屏蔽配置推理服务（FastAPI Agent 根包）。

整体分层架构（企业级 FastAPI 包组织）：
- `app/main.py`：FastAPI 应用工厂与挂载入口，暴露 `app` 实例供 Uvicorn 与 OpenAPI 导出脚本加载。
- `app/api/`：HTTP 路由层（`/health`、`/analyze`）及统一错误响应封装。
- `app/schemas/`：Pydantic v2 入参/出参数据契约与大模型输出防幻觉校验（`validate_advice`）。
- `app/services/`：推理服务层，涵盖多模态 Prompt 组装（`provider.py`）、安全建连重连传输层
  （`transport.py`）与离线确定性模拟引擎（`fixture.py`）。
- `app/core/`：与框架解耦的核心基础设施，包括本地配置加载（`config.py`）与 `X-RA-Trace` 追踪（`trace.py`）。
- `app/cli/` 与 `app/check_kimi.py`：命令行只读连通性检查工具与薄入口。

服务边界：
本服务每次仅处理一轮无状态配置推理，输出可撤销的草稿建议；绝不操控浏览器 DOM、绝不写入业务数据库。
"""

import os

# 在导入 pydantic-ai 前静默其启动 Banner 与联网版本检查，避免污染日志或在离线环境中产生额外外联请求。
os.environ.setdefault("PYDANTIC_AI_NO_BANNER", "1")
os.environ.setdefault("PYDANTIC_AI_NO_VERSION_CHECK", "1")
