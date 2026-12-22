import { exactPattern } from '../../../shared/utils/rules'

export type PageScope = 'exact' | 'path'

export function pagePattern(url: string, scope: PageScope) {
  if (scope === 'exact') return exactPattern(url)
  return exactPattern(url.split(/[?#]/)[0]).slice(0, -1) + '([?#].*)?$'
}
