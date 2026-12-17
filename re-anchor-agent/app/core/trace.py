"""单次请求推理追踪与 `X-RA-Trace` 诊断回执模块。

核心职责：
- 在单次 `/analyze` 请求生命周期内，记录本次推理是否启用、是否真正发出网络请求、
  是否发生过建连重连、上游返回的 HTTP 状态码以及最终归类的错误类别。
- 将上述精简元数据编码为 Base64URL JSON，放入响应头 `X-RA-Trace` 返回给上游 Java 后端与客户端。

隐私与安全红线：
- 本模块**绝不**读取或记录供应商的响应正文、用户意图、网页元素、视口截图或 API 密钥，
  确保任何错误诊断信息都不会泄漏业务页面数据或上游内部推理内容。

上下游关系：
- 上游：`app.api.routes`（每次请求实例化一个 `CallTrace`，并在成功/失败响应中写入 `X-RA-Trace`）。
- 协作：`app.services.transport.ProviderClient`（通过 HTTPX event_hooks 与重连分支回调本对象）。
"""

import json
from base64 import urlsafe_b64encode

import httpx

from app.core.config import ModelConfig


class CallTrace:
    """单次 `/analyze` 请求的隔离追踪上下文（请求级实例，非全局单例）。

    允许输出的字段白名单（客户端与契约测试据此校验）：
    - `mode`: 运行模式（off / fixture / external）
    - `provider`: 供应商标识（kimi / openai / ""）
    - `attempted`: 是否真正进入底层 HTTP 发送阶段
    - `connectionRetries`: 建连阶段安全重连次数（0 或 1）
    - `httpStatus`: 上游模型服务返回的 HTTP 状态码（仅收到响应头时存在）
    - `networkError`: 底层传输异常细分类型（connect / connect_timeout / tls / dns / proxy / read_timeout 等）
    - `errorCode`: 仅在失败响应中附加，供客户端精准展示故障原因
    """

    def __init__(self):
        """初始化默认追踪状态（假设尚未加载配置、未发起外部请求）。"""
        self._data = {"mode": "off", "provider": "", "attempted": False}

    def configure(self, config: ModelConfig):
        """记录本次请求生效的运行模式与供应商名称（不记录密钥或端点细节）。"""
        self._data.update(mode=config.mode, provider=config.provider)

    async def on_request(self, request: httpx.Request):
        """HTTPX 请求发出前的事件钩子。

        注意：进入此钩子仅表示客户端尝试建立连接并发送请求，并不等价于模型服务端
        已经开始推理（例如 TCP 建连超时也会先触发此钩子）。
        """
        # 标记已尝试访问外部模型，并初始化重连计数为 0。
        self._data["attempted"] = True
        self._data.setdefault("connectionRetries", 0)

    def reconnecting(self):
        """记录本次请求因“未发包前的临时建连失败”触发了唯一一次安全重连。"""
        self._data["connectionRetries"] = 1

    def network_failure(self, kind: str):
        """记录底层网络传输失败的细分类别（如 tls / dns / connect_timeout / read_timeout）。"""
        self._data["networkError"] = kind

    async def on_response(self, response: httpx.Response):
        """HTTPX 收到上游响应头时的事件钩子，仅提取状态码，严禁读取响应体。"""
        self._data["httpStatus"] = response.status_code

    def _failure(self, code: str) -> str:
        """将接口层粗粒度错误码细化为面向排障的回执错误类别。

        分类优先级（从外到内）：
        1. 尚未尝试访问外部模型：若本地已选定供应商但处于 `off` 模式，归类为 `AI_DISABLED`；
           否则原样返回（如 `INVALID_INPUT`、`CONTEXT_TOO_LARGE`）。
        2. 触发外层 82 秒总超时预算：直接返回 `AI_TIMEOUT`。
        3. 未收到 HTTP 状态码，或读响应体中途出现网络故障（如响应截断 `protocol`）：
           统一归类为 `PROVIDER_NETWORK`。
        4. 上游返回非 2xx 状态码（例如 400 / 401 / 429 / 500）：归类为 `PROVIDER_HTTP`。
        5. 上游返回 200 但模型输出无法通过 Pydantic Schema 解析（接口层捕获为 `AI_UNAVAILABLE`）：
           归类为 `PROVIDER_OUTPUT`；若是业务证据校验失败（`INVALID_EVIDENCE`），则保留原码。
        """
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
        """生成可直接合并到 FastAPI 响应头的 `X-RA-Trace` 字典。

        使用紧凑 JSON（去除空格）再进行 Base64URL 编码，既保证仅含 ASCII 安全字符
        可直接放入 HTTP Header，又方便 Java 后端与浏览器端直接解码排查。

        Args:
            code: 失败时传入接口层错误码（如 `AI_UNAVAILABLE`、`INVALID_EVIDENCE`）；
                  成功响应传 `None`，回执中不包含 `errorCode` 字段。

        Returns:
            形如 `{"X-RA-Trace": "<base64url-json>"}` 的单键响应头字典。
        """
        receipt = self._data.copy()
        if code:
            receipt["errorCode"] = self._failure(code)
        payload = json.dumps(receipt, separators=(",", ":")).encode()
        return {"X-RA-Trace": urlsafe_b64encode(payload).decode("ascii")}
