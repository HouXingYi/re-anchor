"""Sanitize model input before either provider can inspect it."""

import re

from .models import Context


def safe_context(context: Context) -> Context:
    """Reject documents and credentials before any provider call. Mask identifiers again."""

    def mask(v):
        if isinstance(v, dict):
            return {
                k: (item if k in {"ref", "evidenceSetId", "reasonCode"} else mask(item))
                for k, item in v.items()
            }
        if isinstance(v, list):
            return [mask(x) for x in v]
        if not isinstance(v, str):
            return v
        if re.search(
            r"(?i)(https?://|<[/!a-z]|(?:password|token|secret|cookie|authorization|api.key|密码|验证码)\s*[:=：]|bearer\s+|sk-[\w-]{12,})",
            v,
        ):
            raise ValueError("unsafe input")
        return re.sub(
            r"[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}|(?i:\b(?:so|ord)[-_][\w-]{5,})|\d(?:[ -]?\d){6,}",
            "[已隐藏]",
            v,
        )

    return Context.model_validate(mask(context.model_dump()))
