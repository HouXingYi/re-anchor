# Re:Anchor 配置助手

这个 FastAPI 服务每次只处理一轮配置对话。客户端经 Java 请求建议，随后在浏览器里验证目标并等用户确认。Agent 不能操控网页或写入业务数据库。

## 运行

需要 Python 3.11–3.13。通常从仓库根目录运行 `pnpm dev`。如需单独调试，在本目录执行以下命令。

```powershell
uv sync --frozen
uv run --frozen uvicorn app.main:app --host 127.0.0.1 --port 18001 --no-access-log
```

`GET /health` 返回运行状态、模式、供应商和模型，不含密钥。默认根据仓库根目录下的 `.secrets/kimi.key` 选择是否启用 Kimi。可以用 `RA_MODEL_KEY_FILE` 指向其他密钥文件。模型由服务端配置选择。仅在用户主动发送配置消息时调用模型。发送的视口截图可能包含可见的业务信息。

| `RA_MODEL_MODE` | 行为 |
| --- | --- |
| `auto` | 有可用密钥时使用外部模型，否则关闭 |
| `off` | 关闭分析，客户端仍可手动点选 |
| `fixture` | 使用本地固定逻辑按名称和页面结构生成建议，不访问外部模型 |

## 接口

[接口契约](../contracts/agent/openapi.json)中的 `POST /analyze` 只接受 `operation="configure"`，请求上限 16 MiB。提供用户描述、当前网址、最多 300 个元素或区域、最多 12 条对话和可选草稿。`snapshot` 只需要可用的本地 JPEG 或 PNG 视口图，没有截图时传空对象。服务不会从远程地址取图。

- `elements` 用本轮临时编号关联区域和控件。区域的 `kind` 为 `region`，`parentId` 指向同一索引内的上级区域。`selection` 可提供当前草稿对象的文字、位置和编号。`reference` 可独立提供用户为原始意图点选的网页参照，两者都只引用本轮索引。
- 返回 `found`、`update`、`clarify` 或 `absent`。目标组只允许引用本轮编号。开启 `singleTarget` 后，多个独立操作需要先澄清。同类对象仍可组成一条规则。存在多个合理解释时可返回 2 至 3 个可见选项，页面点选能辅助定位时可返回 `needsReference: true`。澄清期间丢弃修改建议。
- 定位未通过时，客户端可携带新的页面索引和 `correction` 重新请求一次。Agent 每次请求最多发出一次模型推理。连接阶段每次最多等待 6 秒，只有明确尚未发出推理的临时连接故障才允许重连一次。模型处理总预算为 82 秒。
- `X-RA-Trace` 是供客户端解释本次响应的 Base64URL JSON，只记录模式、供应商、是否尝试发送、HTTP 状态、重连次数和错误类别，不包含页面、问题、模型回复或凭据。

## 离线验证

```powershell
uv run --offline --frozen pytest -q
uv run --offline --frozen ruff check app tests
uv run --offline --frozen python ../contracts/agent/export.py
```

测试使用模拟传输。仓库根目录的 `pnpm check:kimi` 会向 Kimi 请求可用模型列表，需另行运行。
