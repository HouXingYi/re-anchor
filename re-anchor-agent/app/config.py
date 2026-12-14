"""Only local configuration can choose the provider, endpoint and credential."""

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

KIMI_MODEL = "kimi-k3.1-pro"
KIMI_ENDPOINT = "https://api.moonshot.cn/v1"
DEFAULT_KEY_PATH = Path(__file__).resolve().parents[2] / ".secrets" / "kimi.key"
Mode = Literal["off", "fixture", "external"]


@dataclass(frozen=True)
class ModelConfig:
    mode: Mode
    provider: str
    model: str
    endpoint: str
    key: str = field(default="", repr=False)

    @classmethod
    def load(cls) -> "ModelConfig":
        mode = os.getenv("RA_MODEL_MODE", "auto").lower()
        provider = os.getenv("RA_MODEL_PROVIDER", "kimi").lower()
        if provider == "kimi":
            endpoint = KIMI_ENDPOINT
            model = os.getenv("RA_MODEL_ID", KIMI_MODEL)
            key_file = os.getenv("RA_MODEL_KEY_FILE", str(DEFAULT_KEY_PATH))
        elif provider == "openai":
            # Legacy, explicit opt-in. Never fall back to reading the Kimi file for another provider.
            endpoint = "https://api.openai.com/v1"
            model = os.getenv("RA_MODEL_ID", "")
            key_file = os.getenv("RA_MODEL_KEY_FILE")
        else:
            raise RuntimeError("provider not configured")

        if mode in ("off", "fixture"):
            return cls(mode, provider, model, endpoint)
        if mode not in ("auto", "external"):
            raise RuntimeError("unknown model mode")

        key = read_key(key_file)
        if not key or model.strip() in ("", "none"):
            return cls("off", provider, model, endpoint)
        return cls("external", provider, model.strip(), endpoint, key)


def read_key(filename: str | None) -> str:
    if not filename:
        return ""
    try:
        value = Path(filename).read_text(encoding="utf-8-sig").strip()
    except (OSError, UnicodeError):
        return ""
    if not value.isascii() or any(char.isspace() for char in value):
        return ""
    return value
