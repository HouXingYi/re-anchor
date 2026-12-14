export const versions = {
  baseline: '初始版本',
  reorder: '商品换序',
  growth: '新增商品',
  drift: '样式改名',
  collision: '同数错配',
  redesign: '结构改版',
  duplicate: '同名歧义',
  deleted: '指定商品删除',
  empty: '列表空态',
  async: '异步加载',
  missing: '指定订单消失',
}

export enum Stage {
  Initial,
  Pending,
  Store,
  PageTwo,
  Menu,
  Detail,
  Packages,
  Expanded,
}
export const primaryOrder = 'SO-20261128-1042'
export type PageState = {
  stage: Stage
  selected: string
  scenario: string
  hasSwitcher: boolean
  shadow: boolean
}

export function initialState(): PageState {
  const query = new URLSearchParams(location.search)
  const hasSwitcher =
    location.pathname === '/' && !query.has('case') && !query.has('test') && !query.has('ready')
  const scenario =
    query.get('case') || (hasSwitcher && localStorage.getItem('fixtureVersion')) || 'baseline'

  return {
    scenario,
    hasSwitcher,
    shadow: scenario === 'shadow' || query.has('shadow'),
    selected: primaryOrder,
    stage: query.get('ready') === '1' ? Stage.Expanded : Stage.Initial,
  }
}

export function productKeys(scenario: string) {
  let keys = ['CB-201', 'CH-065', 'PO-110']
  if (scenario === 'reorder') keys.reverse()
  if (scenario === 'growth') keys.push('AD-008')
  if (scenario === 'deleted') keys.shift()
  if (scenario === 'empty') keys = []
  if (scenario === 'load') keys = Array.from({ length: 1000 }, (_, i) => 'SKU-' + i)

  return keys
}

export function orderNumbers({ stage, scenario }: PageState) {
  if (stage < Stage.PageTwo) return ['1038', '1039', '1040']
  if (scenario === 'missing') return ['1041', '1043']
  if (scenario === 'reorder') return ['1042', '1041', '1043']
  return ['1041', '1042', '1043']
}

export function transition(state: PageState, action?: string, orderId?: string) {
  switch (action) {
    case 'reset':
    case 'all':
      state.stage = Stage.Initial
      break
    case 'pending':
      state.stage = Stage.Pending
      break
    case 'store':
    case 'page1':
      state.stage = Stage.Store
      break
    case 'page2':
    case 'close':
      state.stage = Stage.PageTwo
      break
    case 'more':
      state.selected = orderId!
      state.stage = Stage.Menu
      break
    case 'details':
      state.stage = Stage.Detail
      break
    case 'package':
      state.stage = Stage.Packages
      break
    case 'expand':
      state.stage = state.stage === Stage.Expanded ? Stage.Packages : Stage.Expanded
      break
    default:
      return false
  }
  return true
}
