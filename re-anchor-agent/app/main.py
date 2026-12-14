from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from .config import Mode, ModelConfig
from .models import ChoicesReply, IntentReply, RiskReply, Turn
from .service import analyze

app = FastAPI(title="Re:Anchor · Agent", version="1.0.0", docs_url=None, redoc_url=None)


def error(status, code):
    return JSONResponse(status_code=status, content={"code": code})


@app.middleware("http")
async def limit_body(request: Request, call_next):
    if request.method == "POST":
        size = request.headers.get("content-length", "")
        if not size.isdecimal() or len(size) > 8 or int(size) > 65536:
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
    "/internal/v1/turns",
    response_model=IntentReply | ChoicesReply | RiskReply,
    response_model_exclude_none=True,
)
async def turns(turn: Turn):
    try:
        return await analyze(turn)
    except TimeoutError:
        return error(504, "AI_TIMEOUT")
    except ValueError:
        return error(422, "INVALID_EVIDENCE")
    except Exception:
        # Provider exception bodies can echo page context. Do not expose them.
        return error(503, "AI_UNAVAILABLE")
