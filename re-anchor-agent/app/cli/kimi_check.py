"""Kimi 开放平台连通性与模型可用性诊断脚本核心实现。

安全设计原则：
- 仅向 `GET /v1/models` 发起只读模型列表查询，**绝不发送任何 Prompt 或产生推理计费**；
- 强制 `follow_redirects=False`，防止服务端 3xx 重定向时将 `Authorization: Bearer <key>` 泄漏到第三方域名；
- 所有错误提示仅输出脱敏后的中文诊断文案，绝不把上游原始响应体或密钥内容打印到终端。

上下游关系：
- 上游调用方：`app.check_kimi`（命令行薄入口，支持根目录 `pnpm check:kimi` 执行 `python -m app.check_kimi`）、
  `tests/test_kimi.py`（单元测试直接导入 `verify()` 验证各类 HTTP 状态码处理）。
- 下游依赖：`app.core.config`（读取本地 Kimi 端点、模型 ID 与 `.secrets/kimi.key`）。
"""

import httpx

from app.core.config import KIMI_ENDPOINT, ModelConfig

# 诊断命令单次查询模型列表的 HTTP 超时上限（秒）。
CHECK_TIMEOUT_SECONDS = 10


def verify(config: ModelConfig, client: httpx.Client) -> str:
    """校验当前本地配置是否能正常访问 Kimi 模型列表并命中目标模型。

    Args:
        config: 通过 `ModelConfig.load()` 读取的本地模型配置。
        client: 外部注入的同步 `httpx.Client`（依赖注入便于单测替换为 `MockTransport`）。

    Returns:
        校验通过时返回可读的中文确认提示。

    Raises:
        ValueError: Kimi 未启用、鉴权失败（401/403）、非 2xx 响应、返回格式异常或未找到配置模型时抛出。
    """
    if config.mode != "external" or config.provider != "kimi" or not config.key:
        raise ValueError("Kimi 未启用，请检查 .secrets/kimi.key 和 RA_MODEL_MODE。")
    # 显式关闭重定向跟踪，确保 Bearer Token 只发送给受信任的 KIMI_ENDPOINT。
    response = client.get(
        f"{KIMI_ENDPOINT}/models",
        headers={"Authorization": f"Bearer {config.key}"},
        follow_redirects=False,
    )
    if response.status_code in (401, 403):
        raise ValueError("Kimi 拒绝访问，请检查国内开放平台密钥及权限。")
    if not response.is_success:
        raise ValueError(f"Kimi 模型列表请求失败，HTTP {response.status_code}。")
    try:
        models = {item["id"] for item in response.json()["data"]}
    except (ValueError, TypeError, KeyError):
        raise ValueError("模型列表格式异常。") from None
    if config.model not in models:
        raise ValueError("模型列表里未找到当前配置的模型，请检查 RA_MODEL_ID。")
    return f"Kimi 已返回模型 {config.model}。本次只查询模型列表。"


def main() -> None:
    """CLI 主入口：加载本地配置、执行只读模型列表检测并以友好退出码反馈结果。"""
    try:
        with httpx.Client(timeout=CHECK_TIMEOUT_SECONDS) as client:
            print(verify(ModelConfig.load(), client))
    except httpx.HTTPError:
        # 屏蔽底层 httpx 异常细节，避免暴露代理配置或内部网络栈信息。
        raise SystemExit("无法连接 Kimi 国内开放平台，请检查网络。") from None
    except (RuntimeError, ValueError) as error:
        raise SystemExit(str(error)) from None
