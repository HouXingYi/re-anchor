import type { Advice, BlindCase } from '../../../contracts/policy'
// Sanitized outputs from the original 12 synthetic Kimi trials. No live model call on import.
const archive: Record<string, Advice> = require('./responses.json')
const cases: Omit<BlindCase, 'archive'>[] = [
  ...require('./video.cjs'),
  ...require('./orders.cjs'),
  ...require('./mixed.cjs'),
]
export const blindCases: BlindCase[] = cases.map((spec) => ({ ...spec, archive: archive[spec.id] }))
