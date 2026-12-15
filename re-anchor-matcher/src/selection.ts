import { normalized } from './dom.js'
import type { RowCondition, RowField } from './types.js'

// 不把空白、缺失或含多个数值的字段转为 0。一个单元字段只能提供一个确定的值。
function singleNumber(input: string) {
  const match = /^[^\d.+-]*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)[^\d.+-]*$/u.exec(input)
  return match ? Number(match[1].replaceAll(',', '')) : NaN
}

export function conditionMatches(row: Element, condition: RowCondition) {
  if (!fieldMatches(row, condition)) return false
  return !condition.and || condition.and.every((field) => fieldMatches(row, field))
}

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
