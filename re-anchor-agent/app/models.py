"""Inputs represent captured evidence. No provider, endpoint or credential is client-selectable."""

from base64 import b64decode
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class Snapshot(BaseModel):
    html: str = Field(max_length=8_000_000)
    url: str = Field(max_length=8192)
    expected: list[str] = Field(default_factory=list)
    viewport: str | None = None
    crop: str | None = None
    truncated: bool = False

    @field_validator("viewport", "crop")
    @classmethod
    def local_image(cls, value):
        if value is not None:
            header, _, data = value.partition(",")
            if header not in ("data:image/jpeg;base64", "data:image/png;base64"):
                raise ValueError("only local images")
            raw = b64decode(data, validate=True)
            if not raw.startswith(b"\xff\xd8\xff" if "jpeg" in header else b"\x89PNG\r\n\x1a\n"):
                raise ValueError("invalid image")
        return value


class Before(BaseModel):
    fingerprint: dict
    snapshot: Snapshot


class Candidate(BaseModel):
    name: str
    fingerprint: dict


class RequestEvidence(BaseModel):
    operation: Literal["capture", "repair", "test"]
    intent: str = Field(max_length=4096)
    url: str = Field(max_length=8192, pattern="^https?://")
    snapshot: Snapshot
    fingerprint: dict | None = None
    candidates: list[Candidate] = Field(default_factory=list, max_length=128)
    before: Before | None = None


class Appearance(BaseModel):
    kind: Literal["page", "region", "none"]
    css: str | None = None
    reason: str = ""


class Comparison(BaseModel):
    model_config = ConfigDict(extra="forbid")

    css: str
    op: Literal["equals", "contains", "lt", "gt", "lte", "gte"]
    value: str
    attribute: str | None = None


class Condition(Comparison):
    and_: list[Comparison] | None = Field(default=None, alias="and", max_length=3)


class Suggestion(BaseModel):
    intent: str
    pattern: str
    appearance: Appearance
    candidateIndex: int
    mode: Literal["specific", "position", "many", "condition"]
    css: str | None
    position: int | None
    condition: Condition | None
    confidence: int = Field(ge=0, le=100)
    reason: str
    risks: list[str]
    question: str | None


class Analysis(Suggestion):
    source: Literal["fixture", "external"]
