# /// script
# requires-python = ">=3.11"
# dependencies = ["pydantic-ai-slim==2.81.0"]
# ///
"""Offline contract probe. Each round has a fresh agent and no model history."""
import os
from typing import Literal

os.environ["PYDANTIC_AI_NO_BANNER"] = "1"
os.environ["PYDANTIC_AI_NO_VERSION_CHECK"] = "1"

from pydantic import BaseModel, ConfigDict
from pydantic_ai import Agent, models
from pydantic_ai.exceptions import UnexpectedModelBehavior
from pydantic_ai.messages import ModelResponse, ToolCallPart
from pydantic_ai.models.function import FunctionModel

models.ALLOW_MODEL_REQUESTS = False


class Reply(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["clarify", "previewCandidate", "candidates"]
    detail: str


def run_turn(context: str, fixed_reply: dict) -> Reply:
    def fixture(messages, info):
        assert len(messages) == 1  # No hidden state from a previous Agent run.
        assert not info.function_tools and len(info.output_tools) == 1
        output = info.output_tools[0].name
        return ModelResponse(parts=[ToolCallPart(output, fixed_reply)])

    agent = Agent(FunctionModel(fixture), output_type=Reply, retries=0)
    return agent.run_sync(context).output


if __name__ == "__main__":
    samples = [
        ("仅一行商品", {"kind": "clarify", "detail": "是否包含新增商品？"}),
        ("用户确认每行一个", {"kind": "previewCandidate", "detail": "button.edit"}),
        ("三行中漏一行，误选地址", {"kind": "candidates", "detail": ".product-row button.edit"}),
    ]
    for context, reply in samples:
        assert run_turn(context, reply).model_dump() == reply
        print("ACCEPT", reply["kind"])

    for invalid in [
        {"kind": "click", "detail": "submit"},
        {"kind": "candidates", "detail": ".edit", "publish": True},
    ]:
        try:
            run_turn("negative case", invalid)
        except UnexpectedModelBehavior:
            print("REJECT", invalid["kind"], sorted(invalid))
        else:
            raise AssertionError("unexpected model output accepted")
