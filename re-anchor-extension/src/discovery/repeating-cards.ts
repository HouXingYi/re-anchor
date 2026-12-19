/**
 * @file 重复卡片/列表项容器识别、L2 结构消歧候选生成与 Agent 结构化策略（`AdviceStrategy`）解析器。
 *
 * 上下游位置：
 * - 上游：由 `discovery/regions.ts`（`pickArea` 遇到同名重复容器时调用 `repeatingCardPick` 产出 L2 候选）、
 *   `discovery/discovery.ts`（为点选的重复卡片生成位置与标题上下文）和 `picker/picker.ts`（处理 `AdviceStrategy` 时调用 `resolveStrategy`）。
 * - 下游：依赖 `locator/anchors.ts`、`discovery/links.ts`、`discovery/controls.ts`、`discovery/regions.ts`（`protectedControls`）
 *   以及 `@re-anchor/matcher` 与 `locator/strategies.ts`（`agrees`）完成生成即核验。
 */
import {
  accessibleName,
  compile,
  matchesFeature,
  visible,
  type DomRoot,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import type { AdviceStrategy } from '../../../contracts/policy'
import { anchor, shadowPath, simpleClass, stableId } from '../locator/anchors'
import { generate } from '../locator/locator'
import { agrees, type Candidate } from '../locator/strategies'
import { interactive, isPageSurface, isSensitive, safeText } from './controls'
import { mediaLabel, publicDestination } from './links'
import { isAreaContainer, protectedControls } from './regions'

/** 敏感区域选择器词元（避免将含 token/session 等随机或私密语义的类名作为容器选择器）。 */
const privateToken =
  /secret|private|token|signature|password|credential|cookie|auth|access[-_]?key|session/i

/** 识别出的重复卡片上下文信息。 */
export type RepeatingCard = {
  /** 当前点中或锚定的单张卡片元素。 */
  card: Element
  /** 当前卡片的稳定 CSS 选择器（如 `div.bili-video-card`）。 */
  cardCss: string
  /** 唯一可定位的所属列表/推荐流父容器。 */
  parent: Element
  /** 所属父容器的唯一区域选择器。 */
  parentCss: string
  /** 父容器内全部可见且未嵌套的同类卡片列表（按文档顺序）。 */
  allCards: Element[]
  /** 当前卡片在 `allCards` 中的 1 基序号。 */
  index: number
  /** 当前卡片的简洁中文可读摘要（优先内部标题链接，脱敏后最长 40 字）。 */
  label: string
  /** 若卡片内存在唯一指向某公开内容的链接，则记录该链接及其公开路径匹配片段。 */
  uniqueLink?: { el: Element; dest: string }
}

/** 校验单个元素及其内部可见控件不含密码框/文件上传器等敏感控件。 */
function isSafeCard(el: Element) {
  if (isSensitive(el) || isPageSurface(el) || matchesFeature(el, protectedControls, el))
    return false
  for (const control of el.querySelectorAll(interactive)) {
    if (visible(control) && isSensitive(control)) return false
  }
  return true
}

/** 为单张重复卡片提取稳定选择器（优先 `tag.stableClass`，其次语义列表项 `article`/`li`/`[role=listitem]`）。 */
function cardSelector(card: Element) {
  const tag = CSS.escape(card.localName)
  const cls = simpleClass(card)
  if (cls && !privateToken.test(cls)) return tag + '.' + CSS.escape(cls)
  if (card.matches('article,li')) return tag
  if (card.getAttribute('role') === 'listitem') return tag + '[role="listitem"]'
}

/** 为所属列表父容器寻找唯一且稳定的区域 CSS 选择器（优先稳定 ID、显式地标、稳定类名或 `anchor()`）。 */
function uniqueParentCss(parent: Element, root: DomRoot) {
  const unique = (css: string) => {
    try {
      return root.querySelectorAll(css).length === 1 && parent.matches(css)
    } catch {
      return false
    }
  }
  if (stableId(parent.id) && !privateToken.test(parent.id)) {
    const css = '#' + CSS.escape(parent.id)
    if (unique(css)) return css
  }
  const tag = CSS.escape(parent.localName)
  const cls = simpleClass(parent)
  if (cls && !privateToken.test(cls)) {
    const css = tag + '.' + CSS.escape(cls)
    if (unique(css)) return css
  }
  if (parent.matches('main,section,aside,ul,ol,[role=feed],[role=list]') && unique(tag)) return tag
  try {
    const css = anchor(parent)
    if (css && !privateToken.test(css) && unique(css)) return css
  } catch {
    // 忽略无法锚定的中间层，继续向上查找唯一父容器
  }
}

/** 提取卡片内面向用户的简洁标题摘要（跳过纯数字播放量/时长，优先非媒体文字链接或标题）。 */
function cardLabel(card: Element) {
  const heading = card.querySelector('h1,h2,h3,h4,h5,h6,[role=heading]')
  if (heading && visible(heading) && !isSensitive(heading)) {
    const text = safeText(heading.textContent || '')
    if (text && !text.includes('[脱敏]')) return text.slice(0, 40)
  }
  for (const link of card.querySelectorAll('a[href]')) {
    if (!visible(link) || isSensitive(link)) continue
    if (link.querySelector('img,picture,video,canvas')) continue
    const text = safeText(accessibleName(link) || link.textContent || '')
    if (text && text.length >= 2 && !text.includes('[脱敏]')) return text.slice(0, 40)
  }
  for (const link of card.querySelectorAll('a[href]')) {
    if (!visible(link) || isSensitive(link)) continue
    const label = mediaLabel(link)
    if (label && label !== '封面链接') return label.slice(0, 40)
  }
  const fallback = safeText(card.textContent || '')
  return fallback && !fallback.includes('[脱敏]') ? fallback.slice(0, 40) : ''
}

/** 查找卡片内部可唯一反锚当前卡片的公开内容链接（保证该路径在父列表内不会命中其他卡片）。 */
function findUniqueCardLink(card: Element, parent: Element) {
  const links = Array.from(card.querySelectorAll('a[href]')).filter(
    (el) => visible(el) && !isSensitive(el),
  )
  // 优先选文字标题链接，其次选封面链接，便于展示与回退单链接定位
  links.sort(
    (a, b) =>
      Number(!!a.querySelector('img,picture,video,canvas')) -
      Number(!!b.querySelector('img,picture,video,canvas')),
  )
  for (const el of links) {
    const dest = publicDestination(el)
    if (!dest) continue
    const css = 'a' + dest
    let matches: NodeListOf<Element>
    try {
      matches = parent.querySelectorAll(css)
    } catch {
      continue
    }
    if (matches.length >= 1 && Array.from(matches).every((node) => card.contains(node))) {
      return { el, dest }
    }
  }
}

/** 校验当前候选节点是否构成合法的重复卡片容器，并组装 `RepeatingCard` 上下文。 */
function inspectCard(card: Element): RepeatingCard | undefined {
  if (!visible(card) || !isSafeCard(card) || !isAreaContainer(card)) return
  const cardCss = cardSelector(card)
  if (!cardCss) return
  const root = card.getRootNode() as DomRoot
  for (
    let parent = card.parentElement, depth = 0;
    parent && depth < 5 && !parent.matches('html,body');
    parent = parent.parentElement, depth++
  ) {
    const parentCss = uniqueParentCss(parent, root)
    if (!parentCss) continue
    const matched = Array.from(parent.querySelectorAll(cardCss)).filter(
      (node) =>
        visible(node) &&
        // 排除嵌套在另一张同类卡片内部的同名子容器，避免 `units` 重复计数
        !node.parentElement?.closest(cardCss),
    )
    if (matched.length < 2) continue
    const index = matched.indexOf(card) + 1
    if (index < 1) continue
    return {
      card,
      cardCss,
      parent,
      parentCss,
      allCards: matched,
      index,
      label: cardLabel(card),
      uniqueLink: findUniqueCardLink(card, parent),
    }
  }
}

/**
 * 查找节点本身（`exact = true`）或其所属外层（`exact = false`）的重复卡片容器上下文。
 *
 * @param el 起始 DOM 节点（卡片容器或卡片内的封面/标题等子元素）
 * @param exact 为 `true` 时仅检查 `el` 自身；为 `false` 时最多向上回溯 6 层寻找所属卡片
 * @returns 重复卡片上下文；不构成重复卡片结构时返回 `undefined`
 */
export function findRepeatingCard(el: Element, exact = true): RepeatingCard | undefined {
  if (exact) return inspectCard(el)
  for (
    let node: Element | null = el, depth = 0;
    node && depth <= 6 && !node.matches('html,body,main');
    node = node.parentElement, depth++
  ) {
    const found = inspectCard(node)
    if (found) return found
  }
}

/** 构造重复卡片的通用 `units` 级基础指纹骨架（供按位置、前 N、全部同类与条件筛选复用）。 */
function cardUnitBase(info: RepeatingCard, intent: string): FingerprintV1 {
  return {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    intent,
    scope: {
      origin: location.origin,
      pathPrefix: location.pathname,
      roots: shadowPath(info.parent),
    },
    region: { css: info.parentCss, cardinality: 'one' },
    units: { css: info.cardCss, must: [{ kind: 'visible', equals: true }] },
    target: {
      cardinality: 'onePerUnit',
      css: [info.cardCss],
      must: [
        { kind: 'visible', equals: true },
        { kind: 'not', condition: protectedControls },
      ],
      exclude: [],
      signals: [],
    },
    verify: { ready: 'regionVisible', coverage: 'eachUnit', empty: 'reject' },
  }
}

/** 构造基于卡片内部唯一公开链接反锚定当前整张卡片的 `FingerprintV1`。 */
function cardByContent(info: RepeatingCard, intent: string): FingerprintV1 | undefined {
  if (!info.uniqueLink) return
  const linkCss = 'a' + info.uniqueLink.dest
  return {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    mode: 'specific',
    intent,
    scope: {
      origin: location.origin,
      pathPrefix: location.pathname,
      roots: shadowPath(info.parent),
    },
    region: { css: info.parentCss, cardinality: 'one' },
    target: {
      cardinality: 'one',
      css: [info.cardCss],
      must: [
        { kind: 'self', css: info.cardCss },
        { kind: 'visible', equals: true },
        { kind: 'descendant', css: linkCss },
        { kind: 'not', condition: protectedControls },
      ],
      exclude: [],
      signals: [],
    },
    verify: { ready: 'regionVisible', coverage: 'target', empty: 'reject' },
  }
}

/**
 * 为无法靠自身属性唯一区分的重复卡片容器生成 **L2 结构消歧候选集**：
 * 1. `固定屏蔽第 K 个位置`（`mode: 'position'`）；
 * 2. `只屏蔽这一条的整张卡片`（若卡片内含唯一公开链接，按子链接反锚整卡）；
 * 3. `屏蔽该区域所有同类卡片（共 N 张）`（`mode: 'many'`，仅在所有同类卡片均无敏感控件时提供）；
 * 4. `仅屏蔽里面的主链接`（若卡片内含唯一公开链接且单链接核验通过）。
 *
 * 所有候选均经 `agrees` 实时核验，且仍标记 `clarification.kind = 'ambiguous'` 保持 Fail-Closed，
 * 等待用户在顶部 AI 面板一键确认或输入自定义规则后才正式生效。
 *
 * @param el 用户点选的重复卡片容器元素
 * @param adapter 本地 DOM 匹配适配器
 * @returns 含已核验 L2 候选集与结构化澄清元数据的点选结果；不构成重复卡片时返回 `undefined`
 */
export function repeatingCardPick(el: Element, adapter: LocalRootAdapter) {
  const info = findRepeatingCard(el, true)
  if (!info) return
  const candidates: Candidate[] = []
  const shortLabel = info.label ? '「' + info.label.slice(0, 20) + '」' : ''

  // 1. 按固定第 K 个位置
  const byPos: Candidate = {
    name: '固定屏蔽第 ' + info.index + ' 个位置',
    count: 1,
    explanation: '始终屏蔽列表中的第 ' + info.index + ' 张卡片位置，刷新换内容后依然遮挡该卡位。',
    fingerprint: {
      ...cardUnitBase(info, '固定屏蔽第 ' + info.index + ' 个位置的卡片'),
      mode: 'position',
      position: info.index,
    },
  }
  if (agrees(byPos, adapter, new Set([info.card]))) candidates.push(byPos)

  // 2. 按卡片内部唯一公开链接反锚定当前整张卡片
  const contentFp = cardByContent(
    info,
    shortLabel ? '屏蔽' + shortLabel + '整张卡片' : '屏蔽这一条的整张卡片',
  )
  if (contentFp) {
    const byContent: Candidate = {
      name: shortLabel ? '只屏蔽' + shortLabel + '整张卡片' : '只屏蔽这一条的整张卡片',
      count: 1,
      explanation: '按卡片内部的唯一链接锁定整张卡片，内容换位时仍跟着走，不误伤其他卡片。',
      fingerprint: contentFp,
    }
    if (agrees(byContent, adapter, new Set([info.card]))) candidates.push(byContent)
  }

  // 3. 屏蔽所属区域下所有同类卡片
  if (info.allCards.every(isSafeCard)) {
    const byAll: Candidate = {
      name: '屏蔽所有同类卡片（共 ' + info.allCards.length + ' 张）',
      count: info.allCards.length,
      explanation: '屏蔽当前推荐/列表区域内全部同结构卡片，后续新加载的同类卡片也会一并生效。',
      fingerprint: {
        ...cardUnitBase(info, '屏蔽区域内全部同类卡片'),
        mode: 'many',
      },
    }
    if (agrees(byAll, adapter, new Set(info.allCards))) candidates.push(byAll)
  }

  // 4. 缩小为卡片内部唯一主链接（仅当卡片内有可唯一定位的公开链接时提供）
  if (info.uniqueLink) {
    const linkResult = generate(info.uniqueLink.el)
    const singleLink = linkResult.candidates.find(
      (c) =>
        c.fingerprint.target.cardinality === 'one' &&
        agrees(c, adapter, new Set([info.uniqueLink!.el])),
    )
    if (singleLink) {
      candidates.push({
        ...singleLink,
        count: 1,
        name: '仅屏蔽内部标题/链接',
        explanation: '不遮挡整张卡片，仅屏蔽卡片内部的跳转链接。',
      })
    }
  }

  if (!candidates.length) return
  const intent = shortLabel
    ? '列表卡片 · ' + shortLabel
    : '列表第 ' + info.index + ' 张卡片（共 ' + info.allCards.length + ' 张）'
  return {
    name: intent,
    intent,
    fingerprint: candidates[0].fingerprint,
    candidates,
    clarification: {
      kind: 'ambiguous' as const,
      reason: 'duplicate' as const,
      siblingIndex: info.index,
      siblingCount: info.allCards.length,
      ...(info.label && { label: info.label }),
    },
    summary:
      '点中了同类卡片中的第 ' +
      info.index +
      ' 张（共 ' +
      info.allCards.length +
      ' 张），请在上方确认屏蔽方式。',
  }
}

/** 核验由 `AdviceStrategy` 动态编译出的指纹在当前页面合法命中且无敏感/越界/已屏蔽元素。 */
function verifyStrategyFingerprint(
  fp: FingerprintV1,
  adapter: LocalRootAdapter,
  blocked: (el: Element) => boolean,
  expectedCount?: number,
) {
  let report
  try {
    report = adapter.query(compile(fp), 'verify')
  } catch {
    return
  }
  if (report.decision !== 'matched' || !report.targets.length) return
  if (expectedCount !== undefined && report.targets.length !== expectedCount) return
  const nodes = report.targets.map((ref) => adapter.resolve(ref))
  if (nodes.some((node) => !node || !visible(node) || !isSafeCard(node) || blocked(node))) return
  return nodes as Element[]
}

/**
 * 按大模型输出的结构化策略（`AdviceStrategy`）围绕样本节点（`selectedLayerId` 或 `groups[0].ids`）
 * 编译并实时核验 `FingerprintV1`。
 *
 * 关键设计：
 * - 同时支持 L1 起点（用户先点了封面/标题，再要求“扩到整卡 / 屏蔽第 3 张 / 屏蔽带广告的卡片”）
 *   与 L2/L3 起点（用户直接点了卡片容器后通过对话收敛）；
 * - 当 `strategy` 动态筛选集合（如 `condition` / `position` / `take` / `many`）时，
 *   以样本节点确定父区域与同类卡片结构，再由 `@re-anchor/matcher` 实时算出并核验完整命中集合，
 *   不因模型附带多给了一个样本 ID 而误杀合法条件规则。
 *
 * @param strategy Agent 输出的结构化策略指令
 * @param anchors 本轮可用的样本节点列表（优先当前点选节点与分组节点）
 * @param name 面向用户的规则名称
 * @param adapter 本地 DOM 匹配适配器
 * @param blocked 已屏蔽元素判断谓词
 * @returns 已通过核验的解析结果及主卡片节点；无法满足策略约束时返回 `undefined`
 */
export function resolveStrategy(
  strategy: AdviceStrategy,
  anchors: Element[],
  name: string,
  adapter: LocalRootAdapter,
  blocked: (el: Element) => boolean,
) {
  let info: RepeatingCard | undefined
  const wantCard =
    !!strategy.expandToCard ||
    strategy.mode === 'condition' ||
    strategy.mode === 'position' ||
    strategy.mode === 'many'
  for (const sample of anchors) {
    info =
      findRepeatingCard(sample, true) ?? (wantCard ? findRepeatingCard(sample, false) : undefined)
    if (info) break
  }
  if (!info) return

  let fp: FingerprintV1 | undefined
  let explanation = ''
  let expectedCount: number | undefined

  if (strategy.mode === 'position') {
    const pos = strategy.position
    if (!pos || !Number.isInteger(pos) || pos < 1) return
    fp = { ...cardUnitBase(info, name), mode: 'position', position: pos }
    explanation = '按固定第 ' + pos + ' 个位置屏蔽该列表中的对应卡片。'
    expectedCount = 1
  } else if (strategy.mode === 'condition') {
    const keyword = strategy.contains?.trim()
    if (!keyword) return
    fp = {
      ...cardUnitBase(info, name),
      mode: 'condition',
      condition: { css: ':scope', op: 'contains', value: keyword },
    }
    explanation = '屏蔽当前区域内包含「' + keyword + '」的同类卡片。'
  } else if (strategy.mode === 'many') {
    if (strategy.take !== undefined && strategy.take !== null) {
      if (!Number.isInteger(strategy.take) || strategy.take < 1 || strategy.take > 32) return
      const base = cardUnitBase(info, name)
      fp = {
        ...base,
        mode: 'many',
        target: { ...base.target, take: strategy.take },
      }
      explanation = '按顺序屏蔽当前区域内前 ' + strategy.take + ' 张同类卡片。'
      expectedCount = strategy.take
    } else {
      fp = { ...cardUnitBase(info, name), mode: 'many' }
      explanation = '屏蔽当前区域内全部同类卡片。'
    }
  } else if (strategy.mode === 'specific') {
    fp = cardByContent(info, name)
    explanation = '按卡片内部唯一链接锁定当前整张卡片。'
    expectedCount = 1
  }

  if (!fp) return
  const matched = verifyStrategyFingerprint(fp, adapter, blocked, expectedCount)
  if (!matched) return

  const candidate: Candidate = {
    name,
    fingerprint: fp,
    count: matched.length,
    explanation,
  }
  return {
    card: matched[0],
    pick: {
      name,
      intent: name,
      fingerprint: fp,
      candidates: [candidate],
      summary: '已按策略在当前页面核验命中 ' + matched.length + ' 项。',
    },
  }
}
