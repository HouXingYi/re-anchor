"""FastAPI HTTP 路由与统一错误回执构造模块。

暴露的接口契约（严格对齐 `contracts/agent/openapi.json`）：
- `GET /health`：返回服务存活状态、当前运行模式、模型供应商与模型 ID（绝不含密钥）；
- `POST /analyze`：接收一轮屏蔽配置证据（`ConfigureInput`），在 82 秒总预算内完成
  模型推理（或本地模拟）+ 确定性防幻觉校验，返回 `ConfigureResult` 并附带 `X-RA-Trace` 回执头。

上下游关系：
- 上游：`app.main.create_app()` 将本模块的 `router` 挂载到 FastAPI 应用实例，并复用 `error_response()`
  在中间件与全局异常处理器中保持一致的错误体与 `X-RA-Trace` 格式。
- 下游：`app.core.config`（加载配置）、`app.core.trace`（构造追踪回执）、`app.schemas.configure`
  （入参出参模型与防幻觉校验）、`app.services.fixture` 与 `app.services.provider`（具体推理实现）。
"""

import asyncio
from typing import Annotated

from fastapi import APIRouter, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.core.config import Mode, ModelConfig
from app.core.trace import CallTrace
from app.schemas.configure import ConfigureInput, ConfigureResult, validate_advice
from app.schemas.selector import SelectorInput, SelectorResult, validate_selector_advice
from app.services.fixture import configure_fixture
from app.services.provider import external
from app.services.selector_agent import external_selector, fixture_selector

# 单次 `/analyze` 外部模型推理的外层协程硬超时总预算（单位：秒）。
# 预算账本：单次 TCP 建连最多 6 秒（若失败最多安全重连 1 次）+ 单次推理读取最多 75 秒 = 81 秒，
# 外层 82 秒兜底确保任何极端阻塞或意外挂起都能按时返回 504 AI_TIMEOUT，避免拖垮上游 Java 线程池。
TOTAL_INFERENCE_BUDGET_SECONDS = 82

router = APIRouter()


def error_response(status: int, code: str, trace: CallTrace | None = None) -> JSONResponse:
    """构造带脱敏错误码与 `X-RA-Trace` 诊断头的标准错误响应。

    响应体仅包含 `{"code": "..."}`，绝不回显请求参数或上游异常详情，防止业务页面敏感内容泄漏。

    Args:
        status: HTTP 状态码（如 413、422、503、504）。
        code: 接口层标准错误码（如 `CONTEXT_TOO_LARGE`、`INVALID_INPUT`、`INVALID_EVIDENCE`）。
        trace: 当前请求的 `CallTrace`；在路由进入前的拦截阶段（如请求体过大/入参校验失败）可为 None。
    """
    return JSONResponse(
        status_code=status,
        content={"code": code},
        headers=(trace or CallTrace()).header(code),
    )


class Health(BaseModel):
    """`GET /health` 健康检查响应模型，仅公开非敏感的运行态元数据。"""

    status: str  # 固定为 "ok"，供 Docker healthcheck 与开发脚本探活
    mode: Mode  # 当前生效的推理模式：off / fixture / external
    provider: str  # 当前配置的供应商名称（如 "kimi"）
    model: str  # 当前配置的模型 ID（如 "kimi-k3.1-pro"）


@router.get("/health", response_model=Health)
def health():
    """健康检查与本地模型配置状态探针（每次动态读取本地配置，不输出任何密钥）。"""
    config = ModelConfig.load()
    return {"status": "ok", "mode": config.mode, "provider": config.provider, "model": config.model}


AnalyzeInput = Annotated[ConfigureInput | SelectorInput, Field(discriminator="operation")]
AnalyzeResult = ConfigureResult | SelectorResult


@router.post(
    "/analyze",
    response_model=AnalyzeResult,
    response_model_exclude_none=True,
)
async def configure(turn: AnalyzeInput, response: Response):
    """执行单轮无状态分析（支持新版 CSS-First `operation="selector"` 与历史 `operation="configure"`）。"""
    trace = CallTrace()
    try:
        config = ModelConfig.load()
        trace.configure(config)
        if config.mode == "off":
            return error_response(503, "AI_UNAVAILABLE", trace)
        if isinstance(turn, SelectorInput):
            advice = (
                fixture_selector(turn)
                if config.mode == "fixture"
                else await asyncio.wait_for(
                    external_selector(turn, config, trace), TOTAL_INFERENCE_BUDGET_SECONDS
                )
            )
            result = validate_selector_advice(turn, advice, config.mode)
        else:
            advice = (
                configure_fixture(turn)
                if config.mode == "fixture"
                else await asyncio.wait_for(
                    external(turn, config, trace), TOTAL_INFERENCE_BUDGET_SECONDS
                )
            )
            result = validate_advice(turn, advice, config.mode)
    except TimeoutError:
        return error_response(504, "AI_TIMEOUT", trace)
    except ValueError:
        return error_response(422, "INVALID_EVIDENCE", trace)
    except Exception:
        # 上游模型 SDK 的异常文本可能回显请求上下文或页面内容，严禁直接暴露给调用方。
        return error_response(503, "AI_UNAVAILABLE", trace)
    response.headers.update(trace.header())
    return result
