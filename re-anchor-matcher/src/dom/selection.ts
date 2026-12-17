/**
 * @fileoverview 行级业务条件求值器（Row Condition Evaluator）。
 *
 * 本文件职责：
 * - 实现 `mode: 'condition'` 模式下的复合行条件判断（`conditionMatches`），支持主条件与
 *   最多 3 条 `and` 附加条件在**同一行内**求交集。
 * - 支持文本（`equals` / `contains`）和数值（`lt` / `gt` / `lte` / `gte`）六种运算符，
 *   可从指定属性或归一化文本内容取值，并严格拒绝缺失、重复或含多个歧义数值的字段。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：有 `units` 时由 `src/dom/scope.ts`（`resolveUnits`）逐行调用；无 `units` 时由
 *   `src/core/resolve.ts`（`evaluate`）针对候选最近的行/列表项容器调用。
 * - 下游：依赖 `src/dom/dom.ts` 的 `normalized` 进行 NFKC 与空白归一化。
 */

import { normalized } from './dom.js'
import type { RowCondition, RowField } from '../types.js'

/**
 * 从字段文本中严格提取唯一一个确定数值（支持可选正负号、千分位逗号与小数点）。
 *
 * 安全边界：绝不把空白、缺失文本或包含多个数值（如 `"3/10 件"`）的字段隐式转为 `0` 或截取首数字，
 * 而是返回 `NaN` 令数值比较稳妥返回 `false`，避免误触发低库存/高金额类条件规则。
 */
function singleNumber(input: string) {
  const match = /^[^\d.+-]*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)[^\d.+-]*$/u.exec(input)
  return match ? Number(match[1].replaceAll(',', '')) : NaN
}

/**
 * 判断指定行元素是否同时满足主条件及其所有 `and` 附加条件。
 *
 * @param row 待检验的行元素（或无行定义时回溯得到的候选容器元素）
 * @param condition 行级复合条件配置
 * @returns 是否全部条件均在同一行内成立
 */
export function conditionMatches(row: Element, condition: RowCondition) {
  if (!fieldMatches(row, condition)) return false
  return !condition.and || condition.and.every((field) => fieldMatches(row, field))
}

/**
 * 对单条 `RowField` 规则在给定行内求值。
 *
 * 严格约束：
 * - 传 `:scope` 或行自身匹配选择器时直接读取行元素，否则在行内查询 `querySelectorAll(css)`；
 * - 命中字段元素数量必须严格等于 1（0 个表示字段缺失，>1 个表示行内存在同名歧义字段，均判 `false`）；
 * - 归一化后的实际值不能为空字符串；数值比较要求能解析出唯一有限数字。
 */
function fieldMatches(row: Element, condition: RowField) {
  const { css, attribute, op, value } = condition
  const fields = css === ':scope' || row.matches(css) ? [row] : row.querySelectorAll(css)
  if (fields.length !== 1) return false
  const field = fields[0]
  const actual = normalized((attribute ? field.getAttribute(attribute) : field.textContent) ?? '')
  if (!actual) return false
  if (op === 'contains') return actual.includes(normalized(value))
  if (op === 'equals') return actual === normalized(value)
  const numeric = singleNumber(actual)
  const expected = Number(value)
  if (!Number.isFinite(numeric)) return false
  switch (op) {
    case 'lt':
      return numeric < expected
    case 'gt':
      return numeric > expected
    case 'lte':
      return numeric <= expected
    case 'gte':
      return numeric >= expected
  }
}
