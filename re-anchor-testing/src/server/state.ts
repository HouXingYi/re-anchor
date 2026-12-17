/**
 * 本文件职责：
 * 维护合成履约订单测试站点的状态模型，包括模拟版本字典、七步交互阶段枚举、初始状态解析、
 * 商品/订单测试数据生成及状态转移规则。
 *
 * 在本地验证/回归测试中的作用：
 * 为浏览器端合成页面（`src/browser/fixture.ts`）与 HTML 视图渲染器（`src/server/view.ts`）提供确定性的状态驱动，
 * 支持自由浏览模式下的版本切换以及自动化测试中的 `?case=&ready=` 参数直达。
 */

/**
 * 自由浏览模式下版本下拉框可选的页面变异版本映射表（键为场景 ID，值为中文展示名）。
 */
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

/**
 * 合成订单履约流程的七步递进交互阶段：
 * 初始页 → 待发货 → 直营店筛选 → 第 2 页 → 订单操作菜单 → 订单详情抽屉 → 包裹明细 → 展开包裹商品。
 */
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

/**
 * 主验证订单编号：仅在选中该订单并展开包裹时渲染目标商品列表。
 */
export const primaryOrder = 'SO-20261128-1042'

/**
 * 合成履约页面的完整运行时状态。
 */
export type PageState = {
  /** 当前所处的交互步骤阶段 */
  stage: Stage
  /** 当前选中的订单编号 */
  selected: string
  /** 当前激活的变异场景标识 */
  scenario: string
  /** 是否在页头显示“模拟版本”下拉切换器（仅根路径自由浏览模式开启） */
  hasSwitcher: boolean
  /** 是否将商品列表挂载到双层 Open Shadow DOM 中 */
  shadow: boolean
}

/**
 * 根据当前页面 URL 查询参数与本地存储初始化合成站点状态。
 *
 * 规则说明：
 * - 仅在访问根路径 `/` 且未携带 `case`、`test`、`ready` 参数时开启版本切换器，并读取 `localStorage` 中上次选择的版本；
 * - 显式指定 `?case=...` 时优先使用 URL 参数且隐藏切换器，确保自动化测试用例之间互不干扰；
 * - 携带 `?ready=1` 时直接跳过前序点击步骤进入 `Stage.Expanded` 展开态。
 *
 * @returns 初始化完成的 `PageState` 对象。
 */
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

/**
 * 根据场景标识生成包裹内的商品业务键列表。
 *
 * @param scenario - 当前激活的场景名称。
 * @returns 用于渲染商品行的 SKU 键数组（按场景施加换序、新增、删首项、清空或千行压力数据）。
 */
export function productKeys(scenario: string) {
  let keys = ['CB-201', 'CH-065', 'PO-110']
  if (scenario === 'reorder') keys.reverse()
  if (scenario === 'growth') keys.push('AD-008')
  if (scenario === 'deleted') keys.shift()
  if (scenario === 'empty') keys = []
  if (scenario === 'load') keys = Array.from({ length: 1000 }, (_, i) => 'SKU-' + i)

  return keys
}

/**
 * 根据当前交互阶段与场景返回订单列表展示的订单尾号数组。
 *
 * @param state - 当前页面状态（使用 `stage` 判断分页，使用 `scenario` 模拟目标订单缺失或换序）。
 * @returns 订单编号的四位尾号列表。
 */
export function orderNumbers({ stage, scenario }: PageState) {
  // 未进入第 2 页前展示第一页订单；主订单 1042 位于第 2 页。
  if (stage < Stage.PageTwo) return ['1038', '1039', '1040']
  if (scenario === 'missing') return ['1041', '1043']
  if (scenario === 'reorder') return ['1042', '1041', '1043']
  return ['1041', '1042', '1043']
}

/**
 * 根据按钮触发的动作标识推进或重置合成站点的交互状态机。
 *
 * @param state - 可变页面状态对象，匹配动作后原地更新 `stage` 或 `selected`。
 * @param action - 按钮 `data-act` 属性值（如 `pending`、`store`、`page2`、`more`、`details`、`package`、`expand`、`reset`）。
 * @param orderId - 当 `action === 'more'` 时对应的订单编号。
 * @returns 动作被识别并导致状态转移时返回 `true`，否则返回 `false`。
 */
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
      // “包裹 01”支持在展开商品与收起至包裹层之间切换。
      state.stage = state.stage === Stage.Expanded ? Stage.Packages : Stage.Expanded
      break
    default:
      return false
  }
  return true
}
