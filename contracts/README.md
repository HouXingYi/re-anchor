# 共享契约

- `fingerprint/v1.schema.json` 约束用于传输的指纹对象。正反样本分别在 `example.json` 和 `invalid.json`。还需经过 SDK 编译与 Java 发布校验，核对身份字段、作用域、覆盖策略以及特征数量、深度与权重。
- `agent/openapi.json` 由 `re-anchor-agent` 下 `uv run --frozen python ../contracts/agent/export.py` 生成。仅 Java 调用，禁止网页直接访问。页面资料只发白名单字段。模型只能引用请求中的候选，不能发送脚本、浏览器动作或发布命令。
- `server/` 定义桌面到业务服务的接口。桌面主进程固定请求本机服务，写入附请求标识和幂等键。授权、运行、步骤核验与释放控制权需按顺序进行。
- Electron 与扩展共享的文档路由和回包类型在 `relay.d.ts`，扩展命令及动作定义在 `re-anchor-extension/src/wire.ts`。中继绑定浏览器分区、标签、Frame 与文档代次，过时回包失效。SDK 的公开输入、结果和观察事件见 `re-anchor-matcher/src/types.ts`。

升级指纹结构时同步调整两个校验器、JSON Schema、正反样本和浏览器回归。编译失败的旧版本不可降级为纯 CSS 执行。
