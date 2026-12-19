"""CSS-First 选择器 Agent 的单轮请求/响应数据契约与确定性校验模块。

设计原则：
- 彻底摒弃旧版 30+ 字段的复杂指纹，以标准原生 CSS 选择器 + 可选文本内容过滤（B 方案）作为唯一规则表达；
- 允许大模型直接读取清洗后的页面精简 DOM 树与点选瞬间冻结的局部 HTML 片段（支持 hover 菜单），
  自由生成/改写复杂 CSS 选择器（`:has` / `:not` / `:nth-of-type` / 逗号并集 `,`）；
- `validate_selector_advice()` 在服务端守住确定性红线：拒绝 `html`/`body`/`*`、拒绝误泄漏临时标记 `data-ra-picked`、
  拒绝非标准伪类（如 `:contains(`），确保返回给浏览器的选择器干净安全。
"""

import re
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.schemas.configure import Mask, Message, Snapshot

# 拦截非标准 CSS 伪类及危险通配根选择器
_FORBIDDEN_SELECTOR = re.compile(
    r"^\s*(?:html|body|\*)\s*$|:contains\s*\(|:has-text\s*\(|data-ra-picked",
    re.IGNORECASE,
)


class TextFilter(BaseModel):
    """可选的文本内容过滤条件（弥补原生 CSS 无法按纯文本筛选的短板）。"""

    op: Literal["contains", "equals", "notContains"]
    value: str = Field(min_length=1, max_length=256)

    @field_validator("value")
    @classmethod
    def non_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("empty text filter value")
        return cleaned


class SelectorInput(BaseModel):
    """`POST /analyze`（`operation="selector"`）入参模型。"""

    operation: Literal["selector"]
    intent: str = Field(min_length=1, max_length=4096)
    url: str = Field(max_length=8192, pattern="^https?://")
    domTree: str = Field(default="", max_length=80_000)
    pickedContextHtml: str | None = Field(default=None, max_length=24_000)
    currentSelector: str | None = Field(default=None, max_length=2048)
    currentTextFilter: TextFilter | None = None
    currentName: str | None = Field(default=None, max_length=160)
    currentMask: Mask | None = None
    currentPattern: str | None = Field(default=None, max_length=4096)
    history: list[Message] = Field(default_factory=list, max_length=12)
    snapshot: Snapshot = Field(default_factory=Snapshot)

    @field_validator("intent")
    @classmethod
    def non_blank_intent(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("empty intent")
        return value


class SelectorAdvice(BaseModel):
    """大模型或本地模拟产出的 CSS 选择器建议（严格 JSON Schema 受限解码目标）。"""

    status: Literal["ready", "clarify", "update"]
    selector: str | None = Field(default=None, max_length=2048)
    textFilter: TextFilter | None = None
    name: str | None = Field(default=None, max_length=160)
    reason: str = Field(min_length=1, max_length=4096)
    question: str | None = Field(default=None, max_length=1000)
    mask: Mask | None = None
    pattern: str | None = Field(default=None, max_length=4096)


class SelectorResult(SelectorAdvice):
    """经服务端确定性校验后的最终选择器响应。"""

    source: Literal["fixture", "external"]


def validate_selector_advice(
    data: SelectorInput, advice: SelectorAdvice, source: Literal["fixture", "external"]
) -> SelectorResult:
    """对 SelectorAdvice 执行确定性校验，拦截非法/危险选择器并归一化澄清态。"""
    if advice.status == "clarify" or advice.question:
        question = (advice.question or "请补充你想屏蔽的目标特征或范围。").strip()
        return SelectorResult(
            status="clarify",
            reason=advice.reason.strip() or "需要补充说明。",
            question=question,
            source=source,
        )

    if advice.status == "update":
        return SelectorResult(
            status="update",
            reason=advice.reason.strip(),
            name=advice.name.strip() if advice.name and advice.name.strip() else None,
            mask=advice.mask,
            pattern=advice.pattern.strip() if advice.pattern and advice.pattern.strip() else None,
            source=source,
        )

    selector = (advice.selector or "").strip()
    if not selector or _FORBIDDEN_SELECTOR.search(selector):
        raise ValueError("invalid css selector")
    if "input[type=password]" in selector.replace('"', "").replace("'", "").lower():
        raise ValueError("sensitive password selector forbidden")

    return SelectorResult(
        status="ready",
        selector=selector,
        textFilter=advice.textFilter,
        name=advice.name.strip()[:160] if advice.name and advice.name.strip() else None,
        reason=advice.reason.strip(),
        mask=advice.mask,
        pattern=advice.pattern.strip() if advice.pattern and advice.pattern.strip() else None,
        source=source,
    )
