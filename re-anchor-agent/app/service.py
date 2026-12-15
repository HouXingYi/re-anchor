import asyncio
import re

from .config import ModelConfig
from .configure import ConfigureInput, ConfigureResult, validate_advice
from .configure_fixture import configure_fixture
from .models import Analysis, Appearance, RequestEvidence, Suggestion
from .provider import external
from .trace import CallTrace


def fixture(data: RequestEvidence) -> Suggestion:
    # Deterministic offline adapter. Never treat the accepted test fingerprint as a candidate.
    fp = data.candidates[0].fingerprint if data.candidates else (data.fingerprint or {})
    region = fp.get("region", {}).get("css")
    many = fp.get("target", {}).get("cardinality") in ("many", "onePerUnit")
    css = None
    if data.operation == "test":
        css = next(iter(fp.get("target", {}).get("css", [])), None)
    return Suggestion(
        intent=data.intent or fp.get("intent") or "屏蔽选中目标",
        candidateIndex=0,
        pattern="^" + re.sub(r"([\\^$.*+?()[\]{}|])", r"\\\1", data.url) + "$",
        mode=fp.get("mode", "many" if many else "specific"),
        position=fp.get("position"),
        condition=fp.get("condition"),
        css=css,
        appearance=Appearance(
            kind="region" if region else "page", css=region, reason="本地模拟使用已知区域或测试页"
        ),
        reason="模拟分析根据当前候选推荐，请检查高亮范围。",
        risks=["本地样例没有调用外部模型"],
        confidence=80,
        question=None,
    )


async def analyze(
    data: RequestEvidence | ConfigureInput, trace: CallTrace
) -> Analysis | ConfigureResult:
    config = ModelConfig.load()
    trace.configure(config)
    if config.mode == "off":
        raise RuntimeError("AI disabled")
    if isinstance(data, ConfigureInput):
        advice = (
            configure_fixture(data)
            if config.mode == "fixture"
            else await asyncio.wait_for(external(data, config, trace), 82)
        )
        return validate_advice(data, advice, config.mode)
    if data.operation != "capture" and not data.before:
        raise ValueError("missing previous snapshot")
    suggestion = (
        fixture(data)
        if config.mode == "fixture"
        else await asyncio.wait_for(external(data, config, trace), 82)
    )
    if not 0 <= suggestion.candidateIndex < max(1, len(data.candidates)):
        raise ValueError("invalid candidate")
    if suggestion.appearance.kind == "region" and not suggestion.appearance.css:
        suggestion.appearance = Appearance(kind="none", reason="没有可用的独立区域")
    if suggestion.css and "data-ra-id" in suggestion.css.lower():
        raise ValueError("non-portable selector")
    if data.snapshot.truncated:
        suggestion.risks.append("当前快照不完整，请在原页面确认")
    return Analysis(**suggestion.model_dump(by_alias=True), source=config.mode)
