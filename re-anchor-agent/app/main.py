"""FastAPI 应用工厂与 WSGI/ASGI 启动入口模块。

核心职责：
1. 通过应用工厂 `create_app()` 组装 FastAPI 实例，禁用默认 Swagger/ReDoc 文档页以收缩暴露面；
2. 注册 HTTP 请求体体积保护中间件（限制 POST `Content-Length <= 16 MiB`，超限直接返回 413）；
3. 注册全局 `RequestValidationError` 异常处理器（将 Pydantic 校验失败收敛为 422 `INVALID_INPUT`，
   并附带 `X-RA-Trace` 回执头，彻底避免 FastAPI 默认错误响应把敏感页面数据原样回显）；
4. 挂载 `app.api.routes.router` 暴露 `/health` 与 `/analyze` 接口；
5. 在模块顶层导出 `app`，保持 `uvicorn app.main:app` 与 `contracts/agent/export.py` 兼容。

上下游关系：
- 上游调用方：Uvicorn 启动进程（`Dockerfile`、`deploy/dev.mjs`、`deploy/local.mjs`）、
  OpenAPI 契约导出脚本（`contracts/agent/export.py`）、自动化测试（`tests/`）。
- 下游依赖：`app.api.routes`（路由与统一 `error_response` 构造器）。
"""

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError

from app.api.routes import error_response, router

# POST 请求体硬上限（16 MiB），用于容纳含单张视口截图与最多 300 个元素的 JSON，同时抵御超大包内存耗尽。
MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024


def create_app() -> FastAPI:
    """创建并装配完整的 Re:Anchor Agent FastAPI 应用实例。

    采用应用工厂模式（App Factory）将应用装配逻辑与模块导入解耦，
    便于清晰管理中间件、全局异常处理器与路由挂载顺序。
    """
    # 生产/本地均关闭在线交互式文档（docs_url/redoc_url=None），契约由 contracts/agent/export.py 离线导出。
    application = FastAPI(
        title="Re:Anchor · Agent",
        version="3.0.0",
        docs_url=None,
        redoc_url=None,
    )

    @application.middleware("http")
    async def limit_body(request: Request, call_next):
        """HTTP 中间件：在进入路由和 JSON 反序列化前拦截缺失、非法或超 16 MiB 的 POST 请求。

        说明：
        - 校验 `content-length` 必须为纯十进制数字、位数不超过 8 位（<= 99,999,999）且不大于 16 MiB；
        - 拦截时同样通过 `error_response` 附带 `X-RA-Trace` 回执（`CONTEXT_TOO_LARGE`），方便上游排查。
        """
        if request.method == "POST":
            size = request.headers.get("content-length", "")
            if not size.isdecimal() or len(size) > 8 or int(size) > MAX_REQUEST_BODY_BYTES:
                return error_response(413, "CONTEXT_TOO_LARGE")
        return await call_next(request)

    @application.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError):
        """全局入参校验异常处理器：将 FastAPI/Pydantic 422 异常脱敏收敛为 `INVALID_INPUT`。

        为什么必须覆写 FastAPI 默认的 422 处理器？
        FastAPI 默认会在响应体 `detail[].input` 中回显触发校验失败的原始字段值，
        如果字段里包含用户意图或网页业务信息，会造成不必要的回显与日志泄露；
        覆写后仅返回 `{"code": "INVALID_INPUT"}` 和安全的 `X-RA-Trace` 响应头。
        """
        return error_response(422, "INVALID_INPUT")

    # 挂载业务 HTTP 路由（/health、/analyze）。
    application.include_router(router)
    return application


# 暴露标准 ASGI 应用对象，确保 `uvicorn app.main:app` 与 `from app.main import app` 直接可用。
app = create_app()
