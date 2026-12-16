"""Bounded connection recovery for a single non-streaming model call."""

import socket
import ssl

import httpx

from .trace import CallTrace


def network_error(exc: httpx.TransportError) -> str:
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
    def __init__(self, trace: CallTrace, **kwargs):
        self.trace = trace
        # Keep HTTPX's regular environment proxy selection. A custom transport
        # would bypass it, and transport retries also retry certificate failures.
        super().__init__(
            follow_redirects=False,
            event_hooks={"request": [trace.on_request], "response": [trace.on_response]},
            **kwargs,
        )

    async def send(self, request: httpx.Request, **kwargs) -> httpx.Response:
        connection_failure = None
        sending = False

        async def observe(event, info):
            nonlocal connection_failure, sending
            if event.endswith(".send_request_headers.started"):
                # A proxy CONNECT only sets up the tunnel. No inference was sent.
                if getattr(info.get("request"), "method", None) != b"CONNECT":
                    sending = True
            if event.endswith((".connect_tcp.failed", ".start_tls.failed")):
                # httpcore clears the exception chain on leaving the pool.
                # Read only the cause type here, never its message.
                cause = info["exception"].__cause__
                if isinstance(cause, ssl.SSLError):
                    connection_failure = "tls"
                elif isinstance(cause, socket.gaierror):
                    connection_failure = "dns"
                else:
                    connection_failure = "connect"

        request.extensions["trace"] = observe
        for attempt in (0, 1):
            try:
                return await super().send(request, **kwargs)
            except httpx.TransportError as exc:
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
                connection_failure = None
                self.trace.reconnecting()
