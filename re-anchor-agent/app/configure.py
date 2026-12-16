"""One conversation turn over the current, editable draft and a bounded element index."""

from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator

from .models import Appearance, Snapshot

Mask = Literal["overlay", "blur", "transparent"]
NodeId = Annotated[str, Field(min_length=1, max_length=48)]
MAX_TARGETS = 32
MAX_ELEMENTS = 300


class Rect(BaseModel):
    x: int
    y: int
    width: int = Field(ge=0)
    height: int = Field(ge=0)


class Element(BaseModel):
    id: NodeId
    kind: Literal["region"] | None = None
    parentId: NodeId | None = None
    role: str = Field(max_length=32)
    name: str = Field(max_length=180)
    region: str = Field(max_length=100)
    context: str = Field(max_length=180)
    rect: Rect


class DraftTarget(BaseModel):
    name: str = Field(max_length=160)
    mask: Mask
    fingerprint: dict
    appearance: Appearance


class Draft(BaseModel):
    pattern: str = Field(max_length=4096)
    targets: list[DraftTarget] = Field(max_length=MAX_TARGETS)
    activeIndex: int

    @model_validator(mode="after")
    def selected(self):
        if self.targets:
            if not 0 <= self.activeIndex < len(self.targets):
                raise ValueError("no active target")
        elif self.activeIndex not in (-1, 0):
            raise ValueError("empty draft")
        return self


class Message(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=4096)


class Correction(BaseModel):
    """A bounded explanation of the previous attempt, with no previous node IDs."""

    reason: Literal["unverified", "stale", "structure", "incomplete"]
    failedGroups: list[Annotated[str, Field(min_length=1, max_length=120)]] = Field(
        max_length=MAX_TARGETS
    )


class ConfigureInput(BaseModel):
    operation: Literal["configure"]
    intent: str = Field(min_length=1, max_length=4096)
    url: str = Field(max_length=8192, pattern="^https?://")
    snapshot: Snapshot
    elements: list[Element] = Field(max_length=MAX_ELEMENTS)
    candidates: list = Field(default_factory=list, max_length=0)
    draft: Draft | None = None
    history: list[Message] = Field(default_factory=list, max_length=12)
    correction: Correction | None = None
    truncated: bool = False

    @model_validator(mode="after")
    def validate_evidence(self):
        by_id = {element.id: element for element in self.elements}
        if not self.intent.strip() or len(by_id) != len(self.elements):
            raise ValueError("ambiguous evidence")
        # Parents can occur after their descendants in the shortlist.
        checked: set[str] = set()
        for node in self.elements:
            path: set[str] = set()
            while node.parentId and node.id not in checked:
                parent = by_id.get(node.parentId)
                if not parent or parent.kind != "region" or node.id in path:
                    raise ValueError("invalid region hierarchy")
                path.add(node.id)
                node = parent
            checked.update(path)
        return self


class Group(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    ids: list[NodeId] = Field(min_length=1, max_length=MAX_ELEMENTS)


class Choice(BaseModel):
    id: NodeId
    label: str = Field(min_length=1, max_length=80)


class Advice(BaseModel):
    status: Literal["found", "absent", "clarify", "update"]
    reason: str = Field(min_length=1, max_length=4096)
    question: str | None = None
    choices: list[Choice] = Field(default_factory=list, max_length=3)
    groups: list[Group] = Field(default_factory=list, max_length=MAX_TARGETS)
    action: Literal["append", "replace", "update", "remove"] | None = None
    indices: list[int] = Field(default_factory=list, max_length=MAX_TARGETS)
    pattern: str | None = Field(default=None, max_length=4096)
    mask: Mask | None = None
    appearance: Appearance | None = None


class ConfigureResult(Advice):
    source: Literal["fixture", "external"]


def _clarification(data: ConfigureInput, advice: Advice, source: str) -> ConfigureResult:
    available = {element.id for element in data.elements}

    def includes_id(text: str) -> bool:
        return text in available or any(node in text for node in available if len(node) >= 8)

    choices: list[Choice] = []
    for item in advice.choices:
        label = " ".join(item.label.split())
        if item.id not in available or not label or includes_id(label):
            continue
        if any(c.id == item.id or c.label == label for c in choices):
            continue
        choices.append(Choice(id=item.id, label=label))

    # Discard all edits even if the provider returned changes alongside a question.
    question = (advice.question or "").strip()
    reason = advice.reason
    if includes_id(reason) or advice.status not in ("clarify", "absent"):
        reason = "需要先确认要屏蔽的目标。"
    if not question or includes_id(question):
        question = "你想屏蔽哪一个？" if len(choices) >= 2 else "你想屏蔽哪个区域或控件？"
    return ConfigureResult(
        status="clarify",
        reason=reason,
        question=question,
        choices=choices if len(choices) >= 2 else [],
        source=source,
    )


def validate_advice(data: ConfigureInput, advice: Advice, source: str) -> ConfigureResult:
    """Check model references against this turn. No identifiers come from history or saved cases."""
    if advice.status == "clarify" or advice.question or advice.choices:
        return _clarification(data, advice, source)
    if advice.status == "absent":
        return ConfigureResult(status="absent", reason=advice.reason, source=source)

    if data.correction and advice.status != "found":
        return ConfigureResult(
            status="clarify",
            reason="重新查找时仍未确认目标，已保留原草稿。",
            question="你要屏蔽哪个区域或控件？",
            source=source,
        )

    draft = data.draft
    count = len(draft.targets) if draft else 0
    selected = advice.indices
    if len(set(selected)) != len(selected) or any(i < 0 or i >= count for i in selected):
        raise ValueError("invalid target reference")
    if advice.status == "found":
        if not advice.groups or advice.action not in (None, "append", "replace"):
            raise ValueError("invalid grouping")
        advice.action = advice.action or "append"
        available = {element.id for element in data.elements}
        for group in advice.groups:
            for node in group.ids:
                if node not in available:
                    raise ValueError("unknown or repeated node")
                available.remove(node)
        replacing = advice.action == "replace"
        if replacing and not count:
            raise ValueError("nothing to replace")
        removed = (len(selected) or 1) if replacing else 0
        if count - removed + len(advice.groups) > MAX_TARGETS:
            raise ValueError("too many targets")
    else:
        if advice.groups or advice.action not in (None, "update", "remove"):
            raise ValueError("unexpected mutation")
        advice.action = advice.action or "update"
        if advice.action == "remove" and (
            not count or advice.mask or advice.appearance or advice.pattern
        ):
            raise ValueError("invalid removal")

    if advice.appearance and advice.appearance.kind == "region":
        # Element discovery provides labels and geometry, not raw DOM selectors.
        css = advice.appearance.css
        if not css or not draft or not any(t.appearance.css == css for t in draft.targets):
            raise ValueError("unknown region")

    return ConfigureResult(**advice.model_dump(), source=source)
