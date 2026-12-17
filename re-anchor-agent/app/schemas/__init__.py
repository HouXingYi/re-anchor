"""Pydantic 数据契约与防幻觉校验包（schemas）。

本包定义 `/analyze` 接口的入参/出参模型（同时生成 `contracts/agent/openapi.json` 供 Java 后端共享），
并承载针对大模型输出的硬约束校验逻辑（`validate_advice`），确保任何模型建议都严格立足于本轮页面证据。
"""
