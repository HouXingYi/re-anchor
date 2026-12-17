"""Export the installed FastAPI schemas without a running agent or provider."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "re-anchor-agent"))
from app.main import app

document = app.openapi()
for response in document["paths"]["/analyze"]["post"]["responses"].values():
    response["headers"] = {
        "X-RA-Trace": {
            "description": "仅含本次请求状态与错误类别的 Base64URL JSON，不含页面或模型回复",
            "schema": {"type": "string", "maxLength": 5120},
        }
    }
# Spring's configure contract references these names directly.
for model in ("ConfigureInput", "ConfigureResult"):
    if model not in document["components"]["schemas"]:
        raise RuntimeError(f"Missing shared configure schema {model}")
Path(__file__).with_name("openapi.json").write_text(
    json.dumps(document, indent=2, ensure_ascii=False) + "\n",
    encoding="utf-8",
    newline="\n",
)
