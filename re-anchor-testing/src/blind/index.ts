/**
 * 本文件职责：
 * 聚合全部 12 个无点选盲测合成场景（视频 3 例、订单与商品 5 例、多领域混合 4 例），
 * 并将其与脱敏归档的离线模型回答（`responses.json`）按用例 ID 绑定后统一导出 `blindCases`。
 *
 * 在本地验证/回归测试中的作用：
 * 供合成站点 `/blind` 路由（`src/index.ts`）、离线盲测回归测试（`test/blind.test.cjs`）
 * 以及桌面端盲测辅助工具共享；模块导入阶段不触发任何线上模型请求。
 */
import type { Advice, BlindCase } from '../../../contracts/policy'

// 原始 12 次 Kimi 合成试验的脱敏归档回答；仅做离线静态回放，导入时不发起实时模型调用。
const archive: Record<string, Advice> = require('./responses.json')

// 按业务域合并三组合成盲测页面与标准答案定义。
const cases: Omit<BlindCase, 'archive'>[] = [
  ...require('./video.cjs'),
  ...require('./orders.cjs'),
  ...require('./mixed.cjs'),
]

/**
 * 完整的 12 项盲测用例集合，每项均附带对应的历史归档结构化回答 `archive`。
 */
export const blindCases: BlindCase[] = cases.map((spec) => ({ ...spec, archive: archive[spec.id] }))
