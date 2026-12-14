"""Deterministic model substitute used only when explicitly selected."""

from .models import Choices, Context, Intent, Risk, RiskReport, Suggestion

WRITE = (
    "提交",
    "支付",
    "删除",
    "发货",
    "退款",
    "确认订单",
    "购买",
    "保存",
    "下单",
    "submit",
    "delete",
    "refund",
    "pay ",
)
READ = ("查看", "展开", "详情", "包裹", "筛选", "下一页", "更多", "切换", "折叠")


def fixture(operation: str, ctx: Context):
    """Reproducible test responses. No external inference and no automation."""
    if operation == "suggestIntent":
        name = (ctx.name or "当前控件")[:60]
        single = f"仅识别当前对象的「{name}」"
        group = f"逐行识别所有「{name}」，包含新增行，排除其他区域"
        return Intent(
            kind="intent",
            intent=ctx.intent or (group if ctx.hasPeers else single),
            suggestions=[single, group],
            question="是否包含以后新增的同类行？",
        )
    if operation == "assessPath":
        rows = []
        for i, step in enumerate(ctx.steps, 1):
            if any(w in step.intent.lower() for w in WRITE):
                risk, reason = "possibleWrite", "描述涉及业务变更，需要核实实际影响"
            elif step.action in ("wait", "scroll") or any(w in step.intent for w in READ):
                risk, reason = "read", "看起来只读取或展开内容，仍需人工核对"
            else:
                risk, reason = "unknown", "无法从操作描述判断后果"
            rows.append(Risk(stepNo=i, risk=risk, reason=reason))
        return RiskReport(kind="riskReport", risks=rows)
    options = [
        Suggestion(**c.model_dump(), explanation="以当前区域和业务身份复核。请检查新增行和排除项。")
        for c in ctx.candidates
        if not ctx.scope or c.cardinality == ctx.scope
    ]
    kind = "repairProposal" if operation == "repair" else "candidates"
    return Choices(
        kind=kind if options else "noProposal",
        candidates=options,
        question="高亮对象符合预期吗？" if options else "请在本地重新选取候选并核对范围。",
    )
