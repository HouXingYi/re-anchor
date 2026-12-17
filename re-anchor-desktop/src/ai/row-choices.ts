/**
 * @file 顶部多排导航栏行级澄清与离线降级候选模块（Electron 主进程纯逻辑）。
 *
 * 【本文件职责】
 * 针对用户提出笼统位置类指令（如「屏蔽顶部导航」或「二级导航」）而页面顶部存在多排独立横栏的场景：
 * 1. 从页面索引元素中筛选出顶部互不重叠、同框架、水平重叠的导航/标签横排（最多 3 排）并生成可读标签。
 * 2. `clarifyRows()`：在模型给出了过于宽泛或误含首排的结果时，将其收敛为让用户二选一/多选一的澄清选项，防误屏蔽。
 * 3. `localRowChoices()`：当模型服务网络或接口失败时，在严格限定条件下提供来自当前页面的本地候选行供用户手动点选，
 *    绝不替用户自动修改草稿或承接复合指令。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（纯函数，可直接由单元测试覆盖）。
 * - 上游调用方：`ai/configure.ts`（模型失败降级时调用 `localRowChoices()`，模型返回后调用 `clarifyRows()`）。
 * - 下游依赖：`contracts/policy` 类型契约。
 */
import type { Advice, ConfigInput, IndexedElement } from '../../../contracts/policy'

// 刻意收窄的规则集，仅覆盖纯粹的位置型顶部导航请求；更丰富的语义描述、其他歧义或追问回复均交给模型处理。
const genericTop =
  /^(?:请)?(?:帮我)?(?:屏蔽|隐藏)?(?:掉|一下)?(?:页面|网页)?(?:顶端|顶部|上方|上面|顶)的?(?:导航|菜单|工具栏|横栏)(?:条|栏|区|区域)?[吧。！]?$/u
const secondaryRow =
  /(?:二级|次级)(?:导航|菜单)|分类(?:栏|导航|标签)|(?:顶部|导航|菜单).*第二(?:排|行|栏)|^(?:就|选)?(?:第二排|下(?:面)?(?:一|那)排)[。！]?$/
const compound =
  /同时|以及|和|还有|都要|全部屏蔽|所有|替换|修改|(?:屏蔽|隐藏).*(?:并|再)|网址|域名|透明|遮罩|模糊|不要|除了|排除/

/** 具备导航/栏位语义的 ARIA 角色集合。 */
const navigation = new Set([
  'banner',
  'header',
  'navigation',
  'tablist',
  'menubar',
  'toolbar',
  'nav',
])

/** 横排候选项优先级：`tablist`（分类标签栏）最高，其余导航角色次之，普通多子项区域最低。 */
const priority = (node: IndexedElement) =>
  node.role === 'tablist' ? 2 : Number(navigation.has(node.role))

/**
 * 从页面元素索引中提取顶部互不重叠的横向导航排（最多 3 排）。
 * 过滤条件包括：必须为非搜索区域、位于视口顶端（y ∈ [-5, 108]）、具备横条长宽比、
 * 且与首排属于同一框架前缀（避免混入跨 iframe 区域）并在水平方向有交集（排除独立侧边栏）。
 *
 * @param nodes 当前页面的索引元素列表。
 * @returns 按从上到下顺序排列的顶部横排节点列表（0~3 个）。
 */
function horizontalRows(nodes: IndexedElement[]) {
  const rows = nodes
    .filter(
      ({ id, kind, role, rect: r }) =>
        kind === 'region' &&
        role !== 'search' &&
        r.y >= -5 &&
        r.y <= 108 &&
        r.height >= 18 &&
        r.height <= 108 &&
        r.width >= Math.max(180, r.height * 3) &&
        (navigation.has(role) ||
          nodes.filter((child) => child.parentId === id && !child.kind).length >= 3),
    )
    .sort((a, b) => priority(b) - priority(a) || b.rect.width - a.rect.width)
  // 垂直去重：按优先级与宽度挑选互不纵向重叠（允许 4px 边缘误差）的代表行。
  const distinct: IndexedElement[] = []
  for (const node of rows) {
    const { y, height } = node.rect
    if (distinct.every(({ rect: r }) => y + height <= r.y + 4 || r.y + r.height <= y + 4))
      distinct.push(node)
  }
  const ordered = distinct.sort((a, b) => a.rect.y - b.rect.y)
  if (!ordered.length) return []
  const first = ordered[0]
  // 节点 ID 前缀（如 `p_` vs `q_`）代表不同文档框架，只保留与首排同框且水平重叠的排。
  const prefix = (id: string) => id.slice(0, id.lastIndexOf('_') + 1)
  return ordered
    .filter(
      ({ id, rect: r }) =>
        prefix(id) === prefix(first.id) &&
        r.x < first.rect.x + first.rect.width &&
        first.rect.x < r.x + r.width,
    )
    .slice(0, 3)
}

/**
 * 为候选横排生成面向用户的可读选项名称（识别搜索框整栏或摘取前 3 个子项文字）。
 * @param node 候选横排区域节点。
 * @param nodes 当前页面全量索引元素。
 * @returns 简短中文标签。
 */
function rowLabel(node: IndexedElement, nodes: IndexedElement[]) {
  const inside = nodes.filter(
    ({ rect: r }) =>
      r.x >= node.rect.x &&
      r.x < node.rect.x + node.rect.width &&
      r.y >= node.rect.y &&
      r.y < node.rect.y + node.rect.height,
  )
  if (inside.some((n) => ['search', 'searchbox', 'combobox'].includes(n.role)))
    return '包含搜索框的整栏'
  const names = inside
    .filter((n) => !n.kind && n.name && n.name !== n.role)
    .sort((a, b) => a.rect.x - b.rect.x)
    .slice(0, 3)
    .map((n) => n.name.slice(0, 10))
  return (
    (names.length ? '「' + names.join('、') + '」等' : '') +
    (node.role === 'tablist' ? '分类标签' : '导航项')
  )
}

/** 扩展了前端直选标志 `directChoice` 的 AI/本地建议类型。 */
type RowAdvice = Advice & { directChoice?: boolean }

/**
 * 将多个候选顶部横排封装为标准的 `clarify` 澄清响应结构。
 * @param rows 候选横排节点数组。
 * @param nodes 当前页面全量索引元素。
 * @param directChoice 为 `true` 时前端可直接点选对应行解析（仅在尚无现有草稿目标时允许）。
 * @param answer 可选的原模型回复，用于继承 `source` 与 `traceId`。
 * @returns 构造好的行级澄清建议对象。
 */
function askAboutRows(
  rows: IndexedElement[],
  nodes: IndexedElement[],
  directChoice: boolean,
  answer?: Advice,
): RowAdvice {
  return {
    status: 'clarify',
    source: answer?.source ?? 'local',
    traceId: answer?.traceId,
    groups: [],
    directChoice,
    choices: rows.map((row) => ({ id: row.id, label: rowLabel(row, nodes) })),
    reason: '顶部有多排可以选择。',
    question: '你想屏蔽哪一排？',
  }
}

/**
 * 模型请求失败后的本地降级兜底：仅当无参考、无纠偏、无已有草稿、非复合指令且顶部存在 ≥2 排横栏时，
 * 返回本地候选行供用户手动确认选择（绝不替代 AI 执行复合编辑或直接改动草稿）。
 *
 * @param input 用户配置请求输入。
 * @param nodes 当前页面索引元素。
 * @param failure 解释后的模型失败原因文案。
 * @returns 符合条件时返回本地行级澄清建议；否则返回 `undefined` 让原错误继续抛出。
 */
export function localRowChoices(
  input: ConfigInput,
  nodes: IndexedElement[],
  failure: string,
): RowAdvice | undefined {
  if (input.reference || input.correction || input.draft?.targets.length) return
  const intent = input.intent.replace(/\s/g, '')
  if (compound.test(intent) || !(genericTop.test(intent) || secondaryRow.test(intent))) return
  const rows = horizontalRows(nodes)
  if (rows.length < 2) return
  return {
    ...askAboutRows(rows, nodes, true),
    question: failure + ' 可从本地找到的区域中选择一排。',
  }
}

/**
 * 对模型返回的建议进行行级歧义复核：
 * - 若用户笼统要求屏蔽顶部导航且顶部有多排，将模型的单边猜测转为澄清选项；
 * - 若用户明确限定「二级导航/第二排」但模型误把第一排也囊括进去，同样退回澄清选项；
 * - 若模型自身已经给出了 ≥2 个有效选项，则保留模型选项并标注是否允许直选。
 *
 * @param input 用户配置请求输入。
 * @param nodes 当前页面索引元素。
 * @param answer 模型返回（或本地兜底生成）的原始建议。
 * @returns 复核后的最终建议对象。
 */
export function clarifyRows(
  input: ConfigInput,
  nodes: IndexedElement[],
  answer: Advice,
): RowAdvice {
  if (
    answer.source === 'local' ||
    input.reference ||
    input.correction ||
    answer.needsReference ||
    answer.status === 'update'
  )
    return answer
  const intent = input.intent.replace(/\s/g, '')
  const secondary = secondaryRow.test(intent) && !compound.test(intent)
  if (!genericTop.test(intent) && !secondary) return answer
  const directChoice = !input.draft?.targets.length
  if (answer.status === 'clarify' && (answer.choices?.length ?? 0) >= 2)
    return { ...answer, directChoice }
  const rows = horizontalRows(nodes)
  if (rows.length < 2) return answer
  if (secondary) {
    // 「二级导航/第二排」是对顶部区域的收窄限定，绝不能把第一排也误纳入结果。
    const first = rows[0].rect
    const ids = new Set(answer.groups.flatMap((group) => group.ids))
    const includesFirst = nodes.some(
      ({ id, rect: r }) =>
        ids.has(id) &&
        r.y + r.height / 2 >= first.y &&
        r.y + r.height / 2 < first.y + first.height &&
        r.x + r.width / 2 >= first.x &&
        r.x + r.width / 2 < first.x + first.width,
    )
    if (!includesFirst) return answer
  }
  return askAboutRows(rows, nodes, directChoice, answer)
}
