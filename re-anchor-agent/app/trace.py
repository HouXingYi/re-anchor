"""Small, request-local provider receipt. Never serialize the input or the HTTP exchange."""

import json
import re
from base64 import urlsafe_b64encode
from time import perf_counter

import httpx

from .config import ModelConfig

TRACE_HEADER = "X-RA-Trace"
MAX_HEADER_BYTES = 5120
# Only the final assistant JSON may be retained, and only without embedded private payloads.
PRIVATE_CONTENT = re.compile(
    r"data:image/|\b(?:bearer\s+|sk-)[a-z0-9_-]+|"
    r'"(?:reasoning(?:_content)?|thinking|api[-_]?key|authorization|password|request|snapshot|viewport|crop|html|messages)"\s*:',
    re.I,
)


def _encode(data: dict) -> str:
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return urlsafe_b64encode(payload.encode()).decode("ascii")


class CallTrace:
    """One per /analyze invocation, including failures before transport or validation."""

    def __init__(self):
        self.started = perf_counter()
        self._key = ""
        self._data = {"mode": "off", "provider": "", "model": "", "attempted": False}

    def configure(self, config: ModelConfig):
        self._key = config.key
        self._data.update(mode=config.mode, provider=config.provider)
        self._identifier("model", config.model)

    async def on_request(self, request: httpx.Request):
        # A send attempt is not a receipt from the provider.
        self._data["attempted"] = True
        self._data.setdefault("connectionRetries", 0)

    def reconnecting(self):
        self._data["connectionRetries"] = 1

    def network_failure(self, kind: str):
        self._data["networkError"] = kind

    def _identifier(self, field: str, value: object):
        if not isinstance(value, str) or not re.fullmatch(r"[!-~]{1,200}", value):
            return
        if (self._key and self._key in value) or PRIVATE_CONTENT.search(value):
            return
        self._data[field] = value

    async def on_response(self, response: httpx.Response):
        self._data["httpStatus"] = response.status_code
        for name in ("x-request-id", "x-msh-request-id", "x-moonshot-request-id", "request-id"):
            if name in response.headers:
                self._identifier("requestId", response.headers[name])
                break
        if not response.is_success:
            # An error body may echo the user's request. Only keep the status and headers above.
            return

        # Non-streaming response. HTTPX caches the bytes for the normal OpenAI parser.
        await response.aread()
        try:
            body = response.json()
        except (ValueError, RecursionError):
            return
        if not isinstance(body, dict):
            return
        self._identifier("completionId", body.get("id"))
        self._identifier("model", body.get("model"))
        if "requestId" not in self._data:
            self._identifier("requestId", body.get("request_id"))
        usage = body.get("usage")
        if isinstance(usage, dict):
            for field, key, alternate in (
                ("inputTokens", "prompt_tokens", "input_tokens"),
                ("outputTokens", "completion_tokens", "output_tokens"),
            ):
                tokens = usage.get(key, usage.get(alternate))
                if type(tokens) is int and 0 <= tokens < 2**53:
                    self._data[field] = tokens

        try:
            content = body["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError):
            return
        if self._can_retain(content):
            self._data["content"] = content
        elif content:
            self._data["truncated"] = True

    def _can_retain(self, content: object) -> bool:
        if not isinstance(content, str) or len(content) > MAX_HEADER_BYTES:
            return False
        try:
            obj = json.loads(content)
            if not isinstance(obj, dict):
                return False
            normalized = json.dumps(obj, ensure_ascii=False)
            normalized.encode("utf-8")
        except (ValueError, RecursionError):
            return False
        if self._key and (self._key in content or self._key in normalized):
            return False
        return not PRIVATE_CONTENT.search(normalized)

    def _failure(self, code: str) -> str:
        if not self._data["attempted"]:
            if self._data["provider"] and self._data["mode"] == "off":
                return "AI_DISABLED"
            return code
        status = self._data.get("httpStatus")
        if code == "AI_TIMEOUT":
            return code
        if status is None or "networkError" in self._data:
            return "PROVIDER_NETWORK"
        if status >= 300:
            return "PROVIDER_HTTP"
        return "PROVIDER_OUTPUT" if code == "AI_UNAVAILABLE" else code

    def header(self, code: str | None = None) -> dict[str, str]:
        receipt = self._data.copy()
        receipt["elapsedMs"] = round((perf_counter() - self.started) * 1000)
        if code:
            receipt["errorCode"] = self._failure(code)
        encoded = _encode(receipt)
        if len(encoded) > MAX_HEADER_BYTES:
            receipt.pop("content", None)
            receipt["truncated"] = True
            encoded = _encode(receipt)
        return {TRACE_HEADER: encoded}
