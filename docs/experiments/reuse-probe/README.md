# 开源组件最小验证

2026-12-13 · [技术设计与选型](../../technical-design.md#reuse) · [浏览器脚本](browser_probe.cjs) · [Agent 脚本](agent_probe.py)

目标是检验三个问题。唯一 CSS 是否足以代表某件商品，独立测试器能否抓住同数错配，以及 Python 能否在不保持模型会话的情况下校验每一轮的返回类型。

## 实验结果

| Windows 本机实测 | 观察 | 对设计的影响 |
| --- | --- | --- |
| Playwright 1.58.2、Chromium 145.0.7632.6 | 通过本地路由构造三个不同来源的页面。两层 iframe 内再进入 Open Shadow，找到四个同名按钮。替换商品行后，鼠标点击商品 A、键盘激活地址按钮，实际回调顺序为 `A, address`。 | 可以用 Playwright 从外部核对输入和业务回调。此处没有安装扩展或启用屏蔽。 |
| @medv/finder 4.0.2 | 从 `A,B,C` 的第一项生成 `article:nth-of-type(1) > .edit`，调为 `C,B,A,D` 后同一 CSS 唯一命中 C。生成时禁止使用 ID 和业务属性，以模拟缺少稳定键的页面。 | 这是特定配置下的反例。指纹若要求 A，不能把位置当身份。没有独立身份依据时应提示待复核。 |
| dom-accessibility-api 0.7.0 | 图标控件的可访问名称为「编辑」，角色为 `button`。四个同名控件仍需区域和商品行消歧。 | 适合补充特征。未验证大页面耗时和所有浏览器的可访问性差异。 |
| 故意构造的错误 CSS | 独立预期为 `A,B,C`，实际为 `address,A,B`。两边各三项，断言查出误选地址和漏选 C。重绘后的整组候选另行验证为 `C,B,A,D`。 | 预期清单与候选生成分开，验收要列出具体差异。 |
| Python 3.11.8、pydantic-ai-slim 2.81.0 | 三轮新建 Agent，固定返回追问、只读预览申请、候选，三项均通过。额外输入非法 `click` 类型、带 `publish` 字段的候选，均被拒绝。 | 证明最小输出结构可以约束类型和额外字段。未评估意图理解、真实模型准确率、Java 编排、脚本语义或安全性。 |

两项实验独立运行。浏览器实验采用页面内的本地合成数据和显式断言，未运行正式匹配 SDK。Agent 实验使用 [FunctionModel](https://ai.pydantic.dev/testing/) 和事先写好的响应，禁用真实模型请求。示例中的 `detail` 仅为演示字符串。生产协议应为各类结果定义独立结构及边界校验。

## 复现

在本目录用 PowerShell 运行。首次获取依赖需要网络，运行时无需模型密钥或业务账号。浏览器实验要求 Node.js 20、npm，Python 实验使用 uv。建议在临时目录准备浏览器依赖，保持项目工作区无安装产物。

```powershell
$probe = (Resolve-Path -LiteralPath './browser_probe.cjs').Path
$work = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N')))
$previousNodePath = $env:NODE_PATH
Push-Location -LiteralPath $work.FullName
try {
    npm.cmd install --ignore-scripts --no-save --no-audit --no-fund playwright@1.58.2 @medv/finder@4.0.2 dom-accessibility-api@0.7.0 esbuild@0.25.12
    if ($LASTEXITCODE) { throw '依赖安装失败' }
    & '.\node_modules\.bin\playwright.cmd' install chromium
    if ($LASTEXITCODE) { throw '浏览器安装失败' }
    $env:NODE_PATH = (Join-Path $work.FullName 'node_modules')
    node $probe
    if ($LASTEXITCODE) { throw '浏览器实验失败' }
} finally {
    $env:NODE_PATH = $previousNodePath
    Pop-Location
}
```

```powershell
uv run --no-project --python 3.11 --script ./agent_probe.py
```

成功时浏览器输出一行含 `afterReorder`、`extra`、`missing` 和 `calls` 的 JSON。Python 输出三行 `ACCEPT` 和两行 `REJECT`。断言失败时检查退出码及错误位置。升级组件时应重新验证，若选择器策略发生变化则记录新结果，不能为保留旧现象而绕过断言。
