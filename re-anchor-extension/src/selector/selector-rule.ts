/**
 * @file CSS-First 点选规则构造与单次实时验证器。
 *
 * 设计原则：
 * - 点选 100% 必中：鼠标点到任意合法可见元素（非 `html`/`body`、非密码输入框），立即由 `finder.ts`
 *   生成唯一 CSS 选择器 + 备用选择器，构造极简 `SelectorRuleV2`（`schemaVersion: 2, enginePolicy: 'css-v1'`），
 *   并在点选瞬间跑一次实时匹配与局部 HTML 冻结（支持 hover 菜单）；
 * - 零暗箱自修：AI 改写 CSS 选择器后，仅执行一次轻量 CSS 语法检查与实时匹配（`testCssSelector`），
 *   把真实命中数立刻反馈给前端和用户。
 */
import {
  accessibleName,
  compile,
  type LocalRootAdapter,
  type SelectorRuleV2,
  type TextFilter,
} from '@re-anchor/matcher'
import { isSensitive, safeText } from '../discovery/controls'
import { shadowPath } from '../locator/anchors'
import type { Scope } from '../protocol/wire'
import { capturePickedContext } from './dom-tree'
import { generateCssSelectors } from './finder'

/** 为被点选的 DOM 元素提取简洁可读的中文/原文展示名称。 */
export function readableTargetName(el: Element): string {
  const tagNames: Record<string, string> = {
    a: '链接',
    button: '按钮',
    input: '输入框',
    nav: '导航栏',
    header: '页眉',
    footer: '页脚',
    section: '内容区块',
    article: '文章卡片',
    ul: '列表',
    ol: '列表',
    form: '表单',
    img: '图片',
    div: '页面区域',
  }
  const heading = el.matches('h1,h2,h3,h4,h5,h6,[role=heading]')
    ? el
    : el.querySelector('h1,h2,h3,[role=heading]')
  const raw =
    el.getAttribute('aria-label') ||
    el.getAttribute('title') ||
    el.getAttribute('placeholder') ||
    (heading ? heading.textContent : '') ||
    accessibleName(el) ||
    el.textContent ||
    ''
  const text = safeText(raw).replace(/\s+/g, ' ').trim()
  if (text && !text.includes('[脱敏]')) return text.slice(0, 32)
  return tagNames[el.localName] ?? '页面元素'
}

/** 极简安全红线：禁止点选 `html`/`body` 或密码框本身。 */
export function assertPickableCssTarget(el: Element) {
  if (el.matches('html,body')) throw Error('OBSCURED_TARGET')
  if (
    isSensitive(el) ||
    el.matches('input[type=password]') ||
    el.querySelector('input[type=password]')
  )
    throw Error('SENSITIVE_CONTROL')
}

/**
 * 为点选（或层级切换）的目标元素构建即刻生效的 `SelectorRuleV2` 采集结果。
 * 在点选那一瞬间同步完成：
 * 1. 生成主 CSS 选择器与备用路径；
 * 2. 冻结局部 DOM 片段 `pickedContextHtml`（供后续 AI 对话改写，支持 hover 浮层）；
 * 3. 执行当前瞬间的真实命中统计（`count`）。
 */
export function pickCssRule(target: Element, adapter: LocalRootAdapter, baseScope?: Scope) {
  assertPickableCssTarget(target)
  const { selector, fallbackSelectors } = generateCssSelectors(target)
  const name = readableTargetName(target)
  const roots = [...(baseScope?.roots ?? []), ...shadowPath(target)]
  const rule: SelectorRuleV2 = {
    schemaVersion: 2,
    enginePolicy: 'css-v1',
    intent: name,
    scope: {
      origin: baseScope?.origin ?? location.origin,
      pathPrefix: baseScope?.pathPrefix ?? location.pathname,
      roots,
    },
    selector,
    ...(fallbackSelectors.length ? { fallbackSelectors } : {}),
  }
  const report = adapter.query(compile(rule), 'verify')
  const count = report.targets.length
  const pickedContextHtml = capturePickedContext(target)
  return {
    name,
    intent: name,
    fingerprint: rule,
    candidates: [
      {
        name: '当前 CSS 选择器',
        fingerprint: rule,
        count,
        explanation: '直接使用标准 CSS 选择器定位，可在上方 AI 对话中自由改写为单个或多个目标。',
      },
    ],
    pickedContextHtml,
    summary: count > 0 ? `已选中「${name}」，当前命中 ${count} 项。` : `已选中「${name}」。`,
  }
}

/**
 * 单次校验 CSS 选择器语法并在当前页面执行一次实时命中统计（零自动重试）。
 *
 * @param selector 待校验的 CSS 选择器
 * @param textFilter 可选文本内容过滤条件
 * @param scope 当前文档顶层作用域
 * @param adapter 本地 DOM 匹配适配器
 * @param intent 可选规则名称
 */
export function testCssSelector(
  selector: string,
  textFilter: TextFilter | null | undefined,
  scope: Scope,
  adapter: LocalRootAdapter,
  intent = '自定义目标',
) {
  const cleaned = selector.trim()
  if (!cleaned) return { ok: false as const, syntaxError: 'CSS 选择器不能为空。' }
  try {
    document.createElement('div').matches(cleaned)
  } catch (error) {
    return {
      ok: false as const,
      syntaxError:
        'CSS 选择器语法无效：' + (error instanceof Error ? error.message : String(error)),
    }
  }
  const rule: SelectorRuleV2 = {
    schemaVersion: 2,
    enginePolicy: 'css-v1',
    intent: intent.trim() || '自定义目标',
    scope,
    selector: cleaned,
    ...(textFilter?.value?.trim()
      ? { textFilter: { op: textFilter.op, value: textFilter.value.trim() } }
      : {}),
  }
  try {
    const report = adapter.query(compile(rule), 'verify')
    return {
      ok: true as const,
      count: report.targets.length,
      rule,
    }
  } catch (error) {
    return {
      ok: false as const,
      syntaxError: error instanceof Error ? error.message : String(error),
    }
  }
}
