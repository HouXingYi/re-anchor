"""本地模型配置与密钥加载模块。

设计原则（安全边界）：
- 仅允许服务端本地环境变量与本地密钥文件决定模型供应商、API 端点和凭据。
- 客户端（浏览器插件 / Java 后端）发来的 HTTP 请求绝不能覆盖 endpoint 或携带密钥，
  从而避免 SSRF（服务端请求伪造）与凭据透传风险。

上下游关系：
- 上游调用方：`app.api.routes`（`/health` 与 `/analyze` 每次请求时动态读取配置，支持本地热切换密钥）、
  `app.cli.kimi_check`（命令行检测工具）。
- 下游消费方：`app.services.provider`（使用 `ModelConfig` 初始化 OpenAI 兼容客户端）、
  `app.core.trace`（记录当前运行模式与供应商名称）。
"""

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

# 默认使用国内 Moonshot（Kimi）开放平台及其默认多模态模型。
KIMI_MODEL = "kimi-k3.1-pro"
KIMI_ENDPOINT = "https://api.moonshot.cn/v1"

# 默认密钥路径指向 Monorepo 根目录下的 `.secrets/kimi.key`。
# 当前文件位于 `<repo>/re-anchor-agent/app/core/config.py`，因此向上 3 级（parents[3]）即仓库根目录。
DEFAULT_KEY_PATH = Path(__file__).resolve().parents[3] / ".secrets" / "kimi.key"

# 服务运行模式：
# - off：关闭 AI 推理，/analyze 直接返回 503，客户端降级为纯手动点选；
# - fixture：使用本地确定性规则引擎生成模拟建议，零网络开销，用于离线开发与测试；
# - external：调用真实外部大模型（如 Kimi / OpenAI）。
Mode = Literal["off", "fixture", "external"]


@dataclass(frozen=True)
class ModelConfig:
    """不可变的单次请求模型配置快照。

    使用 `frozen=True` 保证配置加载后不可被业务代码篡改；
    密钥字段设置 `repr=False`，防止打印对象或异常堆栈时把 API Key 泄露到日志中。
    """

    mode: Mode  # 最终生效的运行模式（已结合环境变量与密钥可用性归一化）
    provider: str  # 供应商标识，目前支持 "kimi" 与显式启用的 "openai"
    model: str  # 模型 ID，例如 "kimi-k3.1-pro"
    endpoint: str  # 兼容 OpenAI 协议的 Base URL，不包含具体路径（如 /chat/completions）
    key: str = field(default="", repr=False)  # Bearer 密钥，默认隐藏于 repr() 输出

    @classmethod
    def load(cls) -> "ModelConfig":
        """从本地环境变量与密钥文件即时加载配置。

        每次请求动态调用而非进程启动时缓存一次，这样开发者在本地增删 `.secrets/kimi.key`
        后无需重启 FastAPI 进程即可让 `/health` 和 `/analyze` 立即感知生效。

        环境变量说明：
        - `RA_MODEL_MODE`：`auto`（默认，有可用密钥则启用 external 否则 off）/`off`/`fixture`/`external`
        - `RA_MODEL_PROVIDER`：`kimi`（默认）或 `openai`
        - `RA_MODEL_ID`：覆盖默认模型名称；若为空或 `"none"` 则自动降级为 `off`
        - `RA_MODEL_KEY_FILE`：指定本地密钥文件路径

        Raises:
            RuntimeError: 配置了不支持的供应商名称或未知的运行模式时抛出。
        """
        mode = os.getenv("RA_MODEL_MODE", "auto").lower()
        provider = os.getenv("RA_MODEL_PROVIDER", "kimi").lower()
        if provider == "kimi":
            endpoint = KIMI_ENDPOINT
            model = os.getenv("RA_MODEL_ID", KIMI_MODEL)
            key_file = os.getenv("RA_MODEL_KEY_FILE", str(DEFAULT_KEY_PATH))
        elif provider == "openai":
            # 历史兼容项，需显式开启；绝不回退读取 Kimi 密钥文件，防止误将 Kimi Key 发往 OpenAI。
            endpoint = "https://api.openai.com/v1"
            model = os.getenv("RA_MODEL_ID", "")
            key_file = os.getenv("RA_MODEL_KEY_FILE")
        else:
            raise RuntimeError("provider not configured")

        # off / fixture 模式不触发任何密钥文件读取，保证离线模式完全不接触敏感凭据。
        if mode in ("off", "fixture"):
            return cls(mode, provider, model, endpoint)
        if mode not in ("auto", "external"):
            raise RuntimeError("unknown model mode")

        key = read_key(key_file)
        # 即使配置了 auto/external，只要密钥无效或模型名未配置，仍安全降级为 off。
        if not key or model.strip() in ("", "none"):
            return cls("off", provider, model, endpoint)
        return cls("external", provider, model.strip(), endpoint, key)


def read_key(filename: str | None) -> str:
    """安全读取并校验本地单行 ASCII 密钥文件。

    处理细节：
    - 使用 `utf-8-sig` 编码自动剥离 Windows 记事本等工具可能写入的 UTF-8 BOM；
    - 仅接受纯 ASCII 且不含任何空白字符的字符串，防止将误填的说明文字或换行拼入 HTTP Header；
    - 文件不存在、无权限或编码异常时静默返回空字符串，由上层安全降级为 `off` 模式。

    Args:
        filename: 本地密钥文件的绝对或相对路径，为空时直接返回空字符串。

    Returns:
        合法的去首尾空白密钥字符串；文件不可读或格式非法时返回 `""`。
    """
    if not filename:
        return ""
    try:
        value = Path(filename).read_text(encoding="utf-8-sig").strip()
    except (OSError, UnicodeError):
        return ""
    # HTTP Authorization Header 不允许非 ASCII 或内部空白字符（如换行注入风险）。
    if not value.isascii() or any(char.isspace() for char in value):
        return ""
    return value
