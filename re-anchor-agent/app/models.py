"""Allowlist for model-facing data. Only these fields may leave the service."""
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

Operation = Literal["suggestIntent", "compileIntent", "assessPath", "repair"]
Scope = Literal["one", "onePerUnit", "many"]
Text = Annotated[str, Field(min_length=1, max_length=512)]
Ref = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,72}$")]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class Candidate(Strict):
    ref: Ref
    name: Text
    cardinality: Scope


class Step(Strict):
    action: Literal["click","select","fill","hover","scroll","key","wait","input","change"]
    intent: Text


class Context(Strict):
    role: Text | None = None
    name: Text | None = None
    intent: Text | None = None
    scope: Scope | None = None
    count: int | None = Field(None, ge=0, le=100000)
    hasPeers: bool | None = None
    features: list[Text] = Field(default_factory=list, max_length=24)
    candidates: list[Candidate] = Field(default_factory=list, max_length=12)
    steps: list[Step] = Field(default_factory=list, max_length=80)
    reasonCode: Ref | None = None
    evidenceSetId: Ref | None = None
    feedback: Text | None = None

    @field_validator("candidates")
    @classmethod
    def unique_refs(cls, rows):
        if len({c.ref for c in rows}) != len(rows):
            raise ValueError("duplicate reference")
        return rows


class Turn(Strict):
    jobId: Ref
    turn: int = Field(ge=0, le=200)
    operation: Operation
    contractVersion: Literal[1]
    inputHash: Text
    context: Context


class Suggestion(Candidate):
    explanation: Text


class Risk(Strict):
    stepNo: int = Field(ge=1)
    risk: Literal["read","unknown","possibleWrite"]
    reason: Text


class Intent(Strict):
    kind: Literal["intent","clarify"]
    intent: Text
    suggestions: list[Text] = Field(max_length=5)
    question: Text | None = None


class Choices(Strict):
    kind: Literal["candidates","repairProposal","noProposal","clarify","requestContext"]
    candidates: list[Suggestion] = Field(max_length=12)
    question: Text


class RiskReport(Strict):
    kind: Literal["riskReport"]
    risks: list[Risk] = Field(max_length=80)


class Envelope(Strict):
    jobId: Ref
    turn: int
    operation: Operation
    contractVersion: Literal[1]
    inputHash: Text
    mode: Literal["fixture", "external"]


class IntentReply(Envelope, Intent):
    pass


class ChoicesReply(Envelope, Choices):
    pass


class RiskReply(Envelope, RiskReport):
    pass


def safe_context(context: Context) -> Context:
    """Reject documents and credentials before any provider call. Mask identifiers again."""
    def mask(v):
        if isinstance(v, dict):
            return {k: (item if k in {"ref","evidenceSetId","reasonCode"} else mask(item))
                    for k,item in v.items()}
        if isinstance(v, list):
            return [mask(x) for x in v]
        if not isinstance(v, str):
            return v
        if re.search(r"(?i)(https?://|<[/!a-z]|(?:password|token|secret|cookie|authorization|api.key|密码|验证码)\s*[:=：]|bearer\s+|sk-[\w-]{12,})",v):
            raise ValueError("unsafe input")
        return re.sub(r"[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}|(?i:\b(?:so|ord)[-_][\w-]{5,})|\d(?:[ -]?\d){6,}", "[已隐藏]",v)
    return Context.model_validate(mask(context.model_dump()))
