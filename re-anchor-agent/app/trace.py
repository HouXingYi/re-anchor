"""Request-local status for handling live failures. Never read provider bodies here."""

import json
from base64 import urlsafe_b64encode

import httpx

from .config import ModelConfig


class CallTrace:
    def __init__(self):
        self._data = {"mode": "off", "provider": "", "attempted": False}

    def configure(self, config: ModelConfig):
        self._data.update(mode=config.mode, provider=config.provider)

    async def on_request(self, request: httpx.Request):
        # A transport attempt alone does not prove that inference started.
        self._data["attempted"] = True
        self._data.setdefault("connectionRetries", 0)

    def reconnecting(self):
        self._data["connectionRetries"] = 1

    def network_failure(self, kind: str):
        self._data["networkError"] = kind

    async def on_response(self, response: httpx.Response):
        self._data["httpStatus"] = response.status_code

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
        if code:
            receipt["errorCode"] = self._failure(code)
        payload = json.dumps(receipt, separators=(",", ":")).encode()
        return {"X-RA-Trace": urlsafe_b64encode(payload).decode("ascii")}
