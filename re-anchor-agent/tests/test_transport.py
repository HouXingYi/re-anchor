"""Run the actual provider client and HTTPX transport without opening a socket."""

import json
import socket
import ssl
from base64 import urlsafe_b64decode

import httpcore
import pytest
from fastapi.testclient import TestClient

from app.main import app


def response_bytes(status=200, content='{"status":"absent","reason":"Not found"}'):
    body = json.dumps(
        {
            "id": "test-turn",
            "created": 1,
            "model": "test-model",
            "object": "chat.completion",
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": content},
                    "finish_reason": "stop",
                }
            ],
        }
    ).encode()
    return (
        f"HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\n\r\n"
    ).encode() + body


@pytest.fixture
def network(tmp_path, monkeypatch):
    key = tmp_path / "test.key"
    key.write_text("local-only-key")
    monkeypatch.setenv("RA_MODEL_KEY_FILE", str(key))
    monkeypatch.setenv("RA_MODEL_MODE", "external")
    monkeypatch.setenv("RA_MODEL_PROVIDER", "kimi")
    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setattr("app.config.KIMI_ENDPOINT", "https://provider.invalid/v1")
    attempts, methods = [], []

    class Stream(httpcore.AsyncMockStream):
        def __init__(self, outcome):
            self.outcome = outcome
            super().__init__(outcome if isinstance(outcome, list) else [outcome])

        async def start_tls(self, ssl_context, server_hostname=None, timeout=None):
            if isinstance(self.outcome, ssl.SSLError):
                raise httpcore.ConnectError("private-error") from self.outcome
            return self

        async def write(self, buffer, timeout=None):
            if buffer.startswith((b"CONNECT ", b"POST ")):
                methods.append(buffer.split(b" ", 1)[0])
            if isinstance(self.outcome, httpcore.WriteTimeout):
                raise self.outcome

        async def read(self, max_bytes, timeout=None):
            if isinstance(self.outcome, (httpcore.ReadTimeout, httpcore.ReadError)):
                raise self.outcome
            return await super().read(max_bytes, timeout)

    def run(*outcomes):
        async def connect_tcp(self, host, port, timeout, **kwargs):
            attempts.append((host, port, timeout))
            outcome = outcomes[len(attempts) - 1]
            if isinstance(outcome, socket.gaierror):
                raise httpcore.ConnectError("private-error") from outcome
            if isinstance(outcome, (httpcore.ConnectError, httpcore.ConnectTimeout)):
                raise outcome
            return Stream(outcome)

        monkeypatch.setattr(httpcore.AnyIOBackend, "connect_tcp", connect_tcp)
        data = {
            "operation": "configure",
            "intent": "private-input",
            "url": "https://example.org/",
            "snapshot": {"url": "https://example.org/", "html": ""},
            "elements": [],
        }
        result = TestClient(app).post("/analyze", json=data)
        raw = urlsafe_b64decode(result.headers["X-RA-Trace"]).decode()
        for private in ("private-input", "local-only-key", "private-error"):
            assert private not in raw + result.text
        return result.status_code, json.loads(raw)

    return run, attempts, methods


@pytest.mark.parametrize("error", [httpcore.ConnectTimeout, httpcore.ConnectError])
def test_can_reconnect_before_one_post(network, error):
    run, attempts, methods = network
    status, info = run(error("private-error"), response_bytes())
    assert status == 200, (attempts, methods, info)
    assert attempts == [("provider.invalid", 443, 6)] * 2
    assert methods == [b"POST"]
    assert info["connectionRetries"] == 1
    assert "networkError" not in info


def test_second_connect_failure_stops_without_post(network):
    run, attempts, methods = network
    status, info = run(httpcore.ConnectError("private-error"), httpcore.ConnectTimeout())
    assert status == 503 and len(attempts) == 2 and not methods
    assert info["connectionRetries"] == 1
    assert info["networkError"] == "connect_timeout"
    assert info["errorCode"] == "PROVIDER_NETWORK"


@pytest.mark.parametrize(
    ("failure", "kind", "sent"),
    [
        (ssl.SSLCertVerificationError("private-error"), "tls", False),
        (socket.gaierror("private-error"), "dns", False),
        (httpcore.WriteTimeout("private-error"), "write", True),
        (httpcore.ReadTimeout("private-error"), "read_timeout", True),
        (httpcore.ReadError("private-error"), "read", True),
        (b"", "protocol", True),
    ],
)
def test_no_retry_after_post_or_permanent_failure(network, failure, kind, sent):
    run, attempts, methods = network
    status, info = run(failure)
    assert status == 503 and len(attempts) == 1
    assert methods == ([b"POST"] if sent else [])
    assert info["connectionRetries"] == 0
    assert info["networkError"] == kind
    assert info["errorCode"] == "PROVIDER_NETWORK"


@pytest.mark.parametrize(("code", "error"), [(400, "PROVIDER_HTTP"), (200, "PROVIDER_OUTPUT")])
def test_no_retry_after_request_rejected_or_invalid_output(network, code, error):
    run, attempts, methods = network
    status, info = run(response_bytes(code, "private-error"))
    assert status == 503 and len(attempts) == 1 and methods == [b"POST"]
    assert info["httpStatus"] == code and info["errorCode"] == error
    assert info["connectionRetries"] == 0 and "networkError" not in info


def test_truncated_response_is_a_network_failure_with_a_provider_receipt(network):
    run, attempts, methods = network
    status, info = run(response_bytes()[:-10])
    assert status == 503 and len(attempts) == 1 and methods == [b"POST"]
    assert info["httpStatus"] == 200 and info["errorCode"] == "PROVIDER_NETWORK"
    assert info["connectionRetries"] == 0 and info["networkError"] == "protocol"


def test_reconnect_uses_environment_proxy_for_both_attempts(network, monkeypatch):
    run, attempts, methods = network
    monkeypatch.setenv("NO_PROXY", "")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.invalid:8080")
    tunnel = b"HTTP/1.1 200 Connection Established\r\n\r\n"
    status, info = run(httpcore.ConnectTimeout(), [tunnel, response_bytes()])
    assert attempts == [("proxy.invalid", 8080, 6)] * 2
    assert methods == [b"CONNECT", b"POST"]
    assert status == 200 and info["connectionRetries"] == 1


def test_proxy_rejection_never_sends_post(network, monkeypatch):
    run, attempts, methods = network
    monkeypatch.setenv("NO_PROXY", "")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.invalid:8080")
    status, info = run(response_bytes(407))
    assert status == 503 and len(attempts) == 1 and methods == [b"CONNECT"]
    assert info["connectionRetries"] == 0 and info["networkError"] == "proxy"
    assert "httpStatus" not in info
