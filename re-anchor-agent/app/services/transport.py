"""单次非流式模型调用的底层 HTTP 传输与有界建连恢复模块。

核心设计（为什么不能使用 SDK 默认重试，而要自己写传输层重连）：
在调用大模型（`POST /v1/chat/completions`）时，一次推理既耗时又计费，且并非天然幂等：
1. **绝对禁止“发包后重试”**：一旦 HTTP 请求头已经开始写入底层 Socket（`sending = True`），
   服务端可能已经收到请求并开始推理计费。此时如果因为读超时（`ReadTimeout`）或对端断流
   （`ReadError`）盲目重发 POST，不仅会造成双倍扣费与响应雪崩，还会突破整条链路的 82 秒总预算。
2. **仅允许在“明确尚未发出推理请求”的瞬时建连故障时重连 1 次**：
   - 在客户端与目标主机（或代理）做 TCP 建连时，如果因瞬时网络抖动抛出 `ConnectError` / `ConnectTimeout`，
     并且 httpcore 底层事件证明**尚未开始发送业务 POST 请求头**，此时重连一次是完全安全的。
   - 但如果失败根因是**确定性故障**——例如 TLS 证书校验失败（`ssl.SSLError`）、DNS 域名解析失败
     （`socket.gaierror`）或代理拒绝（HTTP 407 `ProxyError`）——重试毫无意义，立即失败上报。
3. **超时预算如何协同（6s + 75s <= 82s）**：
   - `provider.py` 为单次 HTTPX 调用配置 `Timeout(75, connect=6)`：每次 TCP 建连最多等 6 秒，
     建连成功后等待完整非流式模型回复最多等 75 秒。
   - 若第一次建连在第 6 秒超时并触发唯一一次重连，第二次立即连通并消耗完整 75 秒读取预算，
     总计 `6 + 75 = 81 秒`，刚好落在外层 `routes.py` 的 `asyncio.wait_for(..., 82)` 硬超时保护之内。

上下游关系：
- 上游：`app.services.provider.external()` 将 `ProviderClient` 注入 `AsyncOpenAI(http_client=...)`。
- 协作：`app.core.trace.CallTrace` 记录请求尝试、重连次数、响应状态码与网络错误细分类别。
"""

import socket
import ssl

import httpx

from app.core.trace import CallTrace


def network_error(exc: httpx.TransportError) -> str:
    """将 HTTPX 传输层异常映射为 `X-RA-Trace.networkError` 使用的脱敏短标签。

    只返回枚举级短字符串，绝不透出异常 message（可能包含代理地址、内网 IP 或上游原文）。
    """
    match exc:
        case httpx.ConnectTimeout():
            return "connect_timeout"
        case httpx.ConnectError():
            return "connect"
        case httpx.ProxyError():
            return "proxy"
        case httpx.PoolTimeout():
            return "pool_timeout"
        case httpx.ReadTimeout():
            return "read_timeout"
        case httpx.ReadError():
            return "read"
        case httpx.WriteTimeout() | httpx.WriteError():
            return "write"
        case httpx.ProtocolError():
            return "protocol"
        case _:
            return "other"


class ProviderClient(httpx.AsyncClient):
    """带精细建连观测与安全单次重连能力的 HTTPX 异步客户端。

    为什么通过继承 `httpx.AsyncClient` 而不是自定义 `AsyncHTTPTransport(retries=1)` 来实现？
    1. 保留 HTTPX 默认对环境变量代理（`HTTPS_PROXY` / `NO_PROXY`）的原生支持，自定义 transport 会绕过它；
    2. HTTPX 内置的 transport 级 `retries` 过于粗放，会对 TLS 证书错误也进行重试，而我们需要精确区分
       `tls`、`dns` 与瞬时 `connect` 故障。
    """

    def __init__(self, trace: CallTrace, **kwargs):
        """初始化底层客户端并绑定请求/响应生命周期钩子。

        Args:
            trace: 当前 `/analyze` 请求专属的 `CallTrace` 实例。
            **kwargs: 透传给 `httpx.AsyncClient`（测试时用于注入 `MockTransport`）。
        """
        self.trace = trace
        # 保留 HTTPX 原生环境变量代理选择；禁用自动重定向（follow_redirects=False）防止 API Key 泄漏给跳转目标。
        super().__init__(
            follow_redirects=False,
            event_hooks={"request": [trace.on_request], "response": [trace.on_response]},
            **kwargs,
        )

    async def send(self, request: httpx.Request, **kwargs) -> httpx.Response:
        """发送单次 HTTP 请求，并在满足严格安全条件时对 TCP 建连阶段执行最多 1 次重连。

        实现机制：
        通过 `request.extensions["trace"]` 订阅 `httpcore` 的细粒度底层连接事件，
        精确掌握“有没有开始发业务请求头”以及“建连失败的真实底层异常类型”。
        """
        connection_failure = None  # 记录最近一次建连/TLS 失败的细分根因：tls / dns / connect
        sending = False  # 只要业务请求（非代理 CONNECT 隧道）开始发送请求头即置为 True，此后严禁重试

        async def observe(event, info):
            """httpcore 底层事件回调（在 TCP 建连、TLS 握手、发送请求头等节点触发）。"""
            nonlocal connection_failure, sending
            if event.endswith(".send_request_headers.started"):
                # 注意：HTTPS 代理下的 `CONNECT` 请求只是建立加密隧道，真正的推理 POST 尚未发出；
                # 只有非 CONNECT 方法开始写请求头，才认定业务请求已经进入“可能已达服务端”的不可重试状态。
                if getattr(info.get("request"), "method", None) != b"CONNECT":
                    sending = True
            if event.endswith((".connect_tcp.failed", ".start_tls.failed")):
                # httpcore 在离开连接池时会清空异常链（__cause__），导致外层 httpx 异常无法分辨 TLS/DNS。
                # 因此必须在此事件回调内立刻读取异常根因类型（只读类型 isinstance，绝不读敏感消息文本）。
                cause = info["exception"].__cause__
                if isinstance(cause, ssl.SSLError):
                    connection_failure = "tls"
                elif isinstance(cause, socket.gaierror):
                    connection_failure = "dns"
                else:
                    connection_failure = "connect"

        request.extensions["trace"] = observe
        # 最多尝试 2 轮：attempt=0 为首次发送，attempt=1 为满足全部安全条件后的唯一一次建连重连。
        for attempt in (0, 1):
            try:
                return await super().send(request, **kwargs)
            except httpx.TransportError as exc:
                # 只要满足以下任一条件，立即放弃重试并记录最终网络故障类别：
                # 1. attempt == 1：已用完唯一一次重连额度；
                # 2. sending == True：业务 POST 请求头已发出，重放不安全；
                # 3. connection_failure != "connect"：属于 tls/dns/代理拒绝/无握手记录等非瞬时建连错误；
                # 4. 异常不是 ConnectError 或 ConnectTimeout（如写超时、读超时、协议截断等）。
                if (
                    attempt
                    or sending
                    or connection_failure != "connect"
                    or not isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout))
                ):
                    self.trace.network_failure(
                        connection_failure
                        if connection_failure in {"tls", "dns"}
                        else network_error(exc)
                    )
                    raise
                # 确认属于“未发包前的瞬时 TCP 建连失败”：重置状态、在回执记 1 次重连，进入第 2 轮尝试。
                connection_failure = None
                self.trace.reconnecting()
