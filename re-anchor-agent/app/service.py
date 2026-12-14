"""Coordinate one turn, then validate model references against the local evidence."""

import asyncio

from .config import ModelConfig
from .fixture import fixture
from .models import Choices, RiskReport, Turn
from .privacy import safe_context
from .provider import external

BLOCK_REPAIR = {
    "OBJECT_MISSING",
    "IDENTITY_UNPROVEN",
    "AUTH_EXPIRED",
    "ROOT_UNAVAILABLE",
    "COVERAGE_UNPROVEN",
    "BUDGET_EXCEEDED",
    "SCOPE_UNRESOLVED",
    "STEP_NOT_FOUND",
}


def validate_result(operation, ctx, result):
    if isinstance(result, RiskReport):
        if [r.stepNo for r in result.risks] != list(range(1, len(ctx.steps) + 1)):
            raise ValueError("missing step")
    if isinstance(result, Choices):
        refs = {row.ref: row for row in ctx.candidates}
        seen = set()
        if (result.kind in ("repairProposal", "candidates")) != bool(result.candidates):
            raise ValueError("invalid response kind")
        if result.candidates and (result.kind == "repairProposal") != (operation == "repair"):
            raise ValueError("wrong operation")
        for row in result.candidates:
            old = refs.get(row.ref)
            if (
                old is None
                or old.cardinality != row.cardinality
                or old.name != row.name
                or row.ref in seen
                or (ctx.scope and ctx.scope != row.cardinality)
            ):
                raise ValueError("invalid reference or scope")
            seen.add(row.ref)


async def analyze(turn: Turn):
    ctx = safe_context(turn.context)
    config = ModelConfig.load()
    if config.mode == "off":
        raise RuntimeError("AI unavailable")
    if turn.operation == "repair" and ctx.reasonCode in BLOCK_REPAIR:
        answer = Choices(
            kind="noProposal", candidates=[], question="请先恢复业务对象、登录或采集上下文。"
        )
    elif config.mode == "fixture":
        answer = fixture(turn.operation, ctx)
    else:
        async with asyncio.timeout(30):
            answer = await external(turn.operation, ctx, config)
    validate_result(turn.operation, ctx, answer)
    return {
        **turn.model_dump(exclude={"context"}),
        "mode": config.mode,
        **answer.model_dump(exclude_none=True),
    }
