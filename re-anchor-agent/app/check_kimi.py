"""Explicit model-list check. Never send a prompt or include the response body in diagnostics."""

import httpx

from .config import KIMI_ENDPOINT, ModelConfig


def verify(config: ModelConfig, client: httpx.Client) -> str:
    if config.mode != "external" or config.provider != "kimi" or not config.key:
        raise ValueError("Kimi 未启用，请检查 .secrets/kimi.key 和 RA_MODEL_MODE。")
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
    try:
        with httpx.Client(timeout=10) as client:
            print(verify(ModelConfig.load(), client))
    except httpx.HTTPError:
        raise SystemExit("无法连接 Kimi 国内开放平台，请检查网络。") from None
    except (RuntimeError, ValueError) as error:
        raise SystemExit(str(error)) from None


if __name__ == "__main__":
    main()
