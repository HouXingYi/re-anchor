import asyncio

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from .config import Mode, ModelConfig
from .configure import ConfigureInput, ConfigureResult, validate_advice
from .configure_fixture import configure_fixture
from .provider import external
from .trace import CallTrace

app = FastAPI(title="Re:Anchor · Agent", version="3.0.0", docs_url=None, redoc_url=None)


def error(status: int, code: str, trace: CallTrace | None = None):
    return JSONResponse(
        status_code=status,
        content={"code": code},
        headers=(trace or CallTrace()).header(code),
    )


@app.middleware("http")
async def limit_body(request: Request, call_next):
    if request.method == "POST":
        size = request.headers.get("content-length", "")
        if not size.isdecimal() or len(size) > 8 or int(size) > 16 * 1024 * 1024:
            return error(413, "CONTEXT_TOO_LARGE")
    return await call_next(request)


@app.exception_handler(RequestValidationError)
async def invalid(request: Request, exc: RequestValidationError):
    return error(422, "INVALID_INPUT")


class Health(BaseModel):
    status: str
    mode: Mode
    provider: str
    model: str


@app.get("/health", response_model=Health)
def health():
    config = ModelConfig.load()
    return {"status": "ok", "mode": config.mode, "provider": config.provider, "model": config.model}


@app.post(
    "/analyze",
    response_model=ConfigureResult,
    response_model_exclude_none=True,
)
async def configure(turn: ConfigureInput, response: Response):
    trace = CallTrace()
    try:
        config = ModelConfig.load()
        trace.configure(config)
        if config.mode == "off":
            return error(503, "AI_UNAVAILABLE", trace)
        advice = (
            configure_fixture(turn)
            if config.mode == "fixture"
            else await asyncio.wait_for(external(turn, config, trace), 82)
        )
        result = validate_advice(turn, advice, config.mode)
    except TimeoutError:
        return error(504, "AI_TIMEOUT", trace)
    except ValueError:
        return error(422, "INVALID_EVIDENCE", trace)
    except Exception:
        # Provider exception bodies can echo page context. Do not expose them.
        return error(503, "AI_UNAVAILABLE", trace)
    response.headers.update(trace.header())
    return result
