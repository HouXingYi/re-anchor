import type { Advice, ConfigInput, IndexedElement } from '../../contracts/policy'

// A deliberately narrow fallback for bare positional requests. The model handles
// richer descriptions, other ambiguities and replies to previous questions.
const genericTop =
  /^(?:请)?(?:帮我)?(?:屏蔽|隐藏)?(?:掉|一下)?(?:页面|网页)?(?:顶端|顶部|上方|上面|顶)的?(?:导航|菜单|工具栏|横栏)(?:条|栏|区|区域)?[吧。！]?$/u
const secondaryRow =
  /(?:二级|次级)(?:导航|菜单)|分类(?:栏|导航|标签)|(?:顶部|导航|菜单).*第二(?:排|行|栏)|^(?:就|选)?(?:第二排|下(?:面)?(?:一|那)排)[。！]?$/
const compound =
  /同时|以及|和|还有|都要|全部屏蔽|所有|替换|修改|(?:屏蔽|隐藏).*(?:并|再)|网址|域名|透明|遮罩|模糊|不要|除了|排除/
const navigation = new Set([
  'banner',
  'header',
  'navigation',
  'tablist',
  'menubar',
  'toolbar',
  'nav',
])
const priority = (node: IndexedElement) =>
  node.role === 'tablist' ? 2 : Number(navigation.has(node.role))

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
  const distinct: IndexedElement[] = []
  for (const node of rows) {
    const { y, height } = node.rect
    if (distinct.every(({ rect: r }) => y + height <= r.y + 4 || r.y + r.height <= y + 4))
      distinct.push(node)
  }
  const ordered = distinct.sort((a, b) => a.rect.y - b.rect.y)
  if (!ordered.length) return []
  const first = ordered[0]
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

type RowAdvice = Advice & { directChoice?: boolean }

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

// This is a manual selector, never a substitute for compound AI edits.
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
    // A qualifier like "second row" shouldn't broaden the selection to row one.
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
