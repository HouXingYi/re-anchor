"""底层 HTTPX / httpcore 传输层与安全单次建连重连单元测试。

测试技术说明：
- 本测试不开启任何真实网络 Socket，而是直接拦截 `httpcore.AnyIOBackend.connect_tcp`，
  驱动真实的 `ProviderClient` 与完整 HTTPX/httpcore 连接池状态机运行；
- 精确验证各种网络边界：瞬时 TCP 建连失败安全重连 1 次、二次建连失败及时终止、
  TLS/DNS 确定性故障与已发包后的写/读/协议截断故障绝不重试，以及 `HTTPS_PROXY` 隧道穿透下的行为。
"""

import json
import socket
import ssl
from base64 import urlsafe_b64decode

import httpcore
import pytest
from fastapi.testclient import TestClient

from app.main import app


def response_bytes(status=200, content='{"status":"absent","reason":"Not found"}'):
    """构造原始 HTTP/1.1 响应字节流，供 `httpcore.AsyncMockStream` 在字节层面模拟上游返回。"""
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
    """搭建无真实 Socket 的 `httpcore` 模拟网络环境，记录每次 TCP 建连目标与已写出的 HTTP 方法。"""
    key = tmp_path / "test.key"
    key.write_text("local-only-key")
    monkeypatch.setenv("RA_MODEL_KEY_FILE", str(key))
    monkeypatch.setenv("RA_MODEL_MODE", "external")
    monkeypatch.setenv("RA_MODEL_PROVIDER", "kimi")
    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setattr("app.core.config.KIMI_ENDPOINT", "https://provider.invalid/v1")
    attempts, methods = [], []

    class Stream(httpcore.AsyncMockStream):
        """模拟底层 TCP/TLS 字节流，用于精确注入 TLS 握手失败、写超时、读超时或字节截断场景。"""

        def __init__(self, outcome):
            self.outcome = outcome
            super().__init__(outcome if isinstance(outcome, list) else [outcome])

        async def start_tls(self, ssl_context, server_hostname=None, timeout=None):
            """在 TLS 握手阶段按需抛出包装了 `ssl.SSLError` 的 `ConnectError`。"""
            if isinstance(self.outcome, ssl.SSLError):
                raise httpcore.ConnectError("private-error") from self.outcome
            return self

        async def write(self, buffer, timeout=None):
            """记录实际发送到线上的请求方法（`CONNECT` 或 `POST`），并在配置了写超时时抛出异常。"""
            if buffer.startswith((b"CONNECT ", b"POST ")):
                methods.append(buffer.split(b" ", 1)[0])
            if isinstance(self.outcome, httpcore.WriteTimeout):
                raise self.outcome

        async def read(self, max_bytes, timeout=None):
            """在读响应阶段按需注入 `ReadTimeout` 或 `ReadError`。"""
            if isinstance(self.outcome, (httpcore.ReadTimeout, httpcore.ReadError)):
                raise self.outcome
            return await super().read(max_bytes, timeout)

    def run(*outcomes):
        """按顺序为每次 `connect_tcp` 注入预设结果，发起 `/analyze` 请求并断言零隐私泄露。"""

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
            "snapshot": {},
            "elements": [],
        }
        result = TestClient(app).post("/analyze", json=data)
        raw = urlsafe_b64decode(result.headers["X-RA-Trace"]).decode()
        # 无论底层如何报错，用户输入、密钥与底层异常原文都绝不能出现在响应体或回执头中。
        for private in ("private-input", "local-only-key", "private-error"):
            assert private not in raw + result.text
        return result.status_code, json.loads(raw)

    return run, attempts, methods


@pytest.mark.parametrize("error", [httpcore.ConnectTimeout, httpcore.ConnectError])
def test_can_reconnect_before_one_post(network, error):
    """验证首次 TCP 建连瞬时失败（未发 POST）时自动以 6 秒超时安全重连 1 次并最终成功。"""
    run, attempts, methods = network
    status, info = run(error("private-error"), response_bytes())
    assert status == 200, (attempts, methods, info)
    assert attempts == [("provider.invalid", 443, 6)] * 2
    assert methods == [b"POST"]
    assert info["connectionRetries"] == 1
    assert "networkError" not in info


def test_second_connect_failure_stops_without_post(network):
    """验证第 2 次建连仍失败时立即停止（绝不发 POST、不做第 3 次尝试），并返回 503 与故障细节。"""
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
    """验证确定性故障（TLS/DNS）或已开始发包后的写/读/空响应故障严禁重试，并精准分类 `networkError`。"""
    run, attempts, methods = network
    status, info = run(failure)
    assert status == 503 and len(attempts) == 1
    assert methods == ([b"POST"] if sent else [])
    assert info["connectionRetries"] == 0
    assert info["networkError"] == kind
    assert info["errorCode"] == "PROVIDER_NETWORK"


@pytest.mark.parametrize(("code", "error"), [(400, "PROVIDER_HTTP"), (200, "PROVIDER_OUTPUT")])
def test_no_retry_after_request_rejected_or_invalid_output(network, code, error):
    """验证服务端返回 HTTP 400 或非法 JSON 正文时不重连，并在回执中保留准确 `httpStatus`。"""
    run, attempts, methods = network
    status, info = run(response_bytes(code, "private-error"))
    assert status == 503 and len(attempts) == 1 and methods == [b"POST"]
    assert info["httpStatus"] == code and info["errorCode"] == error
    assert info["connectionRetries"] == 0 and "networkError" not in info


def test_truncated_response_is_a_network_failure_with_a_provider_receipt(network):
    """验证收到 200 响应头但正文被中途截断时，保留 `httpStatus=200` 同时归类为 `PROVIDER_NETWORK/protocol`。"""
    run, attempts, methods = network
    status, info = run(response_bytes()[:-10])
    assert status == 503 and len(attempts) == 1 and methods == [b"POST"]
    assert info["httpStatus"] == 200 and info["errorCode"] == "PROVIDER_NETWORK"
    assert info["connectionRetries"] == 0 and info["networkError"] == "protocol"


def test_reconnect_uses_environment_proxy_for_both_attempts(network, monkeypatch):
    """验证配置 `HTTPS_PROXY` 时两次建连都走代理，且 `CONNECT` 隧道建连失败/完成后不会误判为已发 POST。"""
    run, attempts, methods = network
    monkeypatch.setenv("NO_PROXY", "")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.invalid:8080")
    tunnel = b"HTTP/1.1 200 Connection Established\r\n\r\n"
    status, info = run(httpcore.ConnectTimeout(), [tunnel, response_bytes()])
    assert attempts == [("proxy.invalid", 8080, 6)] * 2
    assert methods == [b"CONNECT", b"POST"]
    assert status == 200 and info["connectionRetries"] == 1


def test_proxy_rejection_never_sends_post(network, monkeypatch):
    """验证代理返回 407 拒绝鉴权时绝不重连且不发送业务 POST，故障类别准确记为 `proxy`。"""
    run, attempts, methods = network
    monkeypatch.setenv("NO_PROXY", "")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.invalid:8080")
    status, info = run(response_bytes(407))
    assert status == 503 and len(attempts) == 1 and methods == [b"CONNECT"]
    assert info["connectionRetries"] == 0 and info["networkError"] == "proxy"
    assert "httpStatus" not in info
