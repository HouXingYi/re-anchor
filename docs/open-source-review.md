# 开源方案与自研边界

本页说明 V5 使用的依赖和取舍。既有研究的代码版本、评估数据和引用保留在[定位与修复调研](research/locator-reuse.md)。实验目录下的原型用于说明早期验证结论，不随应用打包。

| 模块 | 直接复用 | 项目保留的业务逻辑 |
| --- | --- | --- |
| 桌面与浏览器 | Electron 原生 WebContentsView、session、Tray、capturePage | 原生视图生命周期、激活链接、受限 IPC、文档身份和浏览器分区 |
| 前端 | React、Ant Design、Lucide、Vite | 采集确认、目标归属、修复报告和样本对比，离线原型共用工作区组件 |
| 元素匹配 | Chromium CSS 查询、MutationObserver、ShadowRoot、正则 | 指纹特征、范围与身份约束、候选打分、拒绝歧义、跨根路由和动态屏蔽 |
| 状态与数据 | Spring Boot、MyBatis-Plus、Spring JDBC、Flyway、MySQL | 机会去重、健康度、待办、修复原子覆盖和样本留档 |
| AI | FastAPI、Pydantic、Pydantic AI、OpenAI 兼容客户端、Kimi | 证据选择、提示、候选解释、结构化校验和人工确认 |
| 验证 | Playwright、Chromium、Vitest、Node 测试、pytest、Spring 测试 | 本地夹具、稳定对象身份、快照和历史报告 |

## 为什么保留独立匹配 SDK

Similo2 的多特征排序、Healenium 的候选再查询、Stagehand 的语义证据与结构化建议都启发了设计。它们没有成为本项目的运行时依赖。浏览器必须持续识别新增或替换的节点、限制同一页面内多个区域、在同名目标中拒绝误选，这些判定直接决定屏蔽效果。最终判断由本地引擎完成，详见[SDK 设计](technical-design/matcher.md)。

## 为什么移除桌面端自动化驱动

操作人员在正常浏览器中自行到达目标页面状态。日常策略只需要当前文档、已加载的规则和 DOM 变更。生产宿主不再打包 Playwright Core 驱动。工程测试仍使用 Playwright 控制合成页面和检查 Windows 便携版。

## 为什么保持单次模型请求

采集与自愈只需针对当前可见证据给出建议。模型没有执行页面动作、写入策略或访问数据库的工具。结构化回答、用户补充说明、重新预览与确认足以完成业务流程。增加长时任务编排会带来额外的持久化和重试语义，本版没有相应需求。

## 复查方法

在相同用例与预期对象上比较误选、漏选、歧义拒绝、耗时和依赖维护成本。动态遮罩与跨文档路由在真实扩展环境验证，静态快照负责对象身份回归。测试输入与结果范围见[验证记录](implementation-status.md)。
