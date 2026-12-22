/**
 * 本文件职责：
 * 浏览器端回归测试与静态快照执行器（构建产物为 `dist/runner.js`），
 * 负责加载盲测评分接口并向 `window` 注册 `runFixture`、`showFrozen`、`markFrozen`、`readMarked` 全局方法。
 *
 * 在本地验证/回归测试中的作用：
 * 注入到 `/empty`、`/blind` 或携带 `?test=1` 的合成页面中，供 Playwright 与隔离实验室页面调用：
 * - 在实时页或静态快照上运行 `@re-anchor/matcher`，处理异步等待并汇总命中结果与诊断细节；
 * - 在冻结 HTML 快照上支持高亮展示预期节点以及交互式人工点选标注。
 */
import '../blind/score'
import {
  accessibleName,
  matcher,
  createDOMAdapter,
  visible,
  type FingerprintV1,
} from '@re-anchor/matcher'
import { mountSnapshot, renderFrozen, type Snapshot } from './snapshot'

/**
 * `window.runFixture` 接收的单次评估任务规格。
 */
type Spec = {
  /** 待编译并执行的定位指纹 */
  fingerprint: FingerprintV1
  /** 可选静态快照；提供时先将快照挂载到当前文档再执行匹配 */
  snapshot?: Snapshot
  /** 是否为命中的 DOM 元素绘制蓝色描边高亮 */
  highlight?: boolean
  /** 匹配模式：`verify` 为完整语义校验（默认），`css` 为原始 CSS 对照基线 */
  mode?: 'verify' | 'css'
}

/**
 * 从实际命中的 DOM 元素提取用于测试断言比对的观测业务键。
 * 优先级：所属商品行的 `data-item` > 收货信息区的 `'address'` > 元素自身 `data-key` / `id` / 可访问名称 > 顺序兜底键。
 *
 * @param el - 匹配器命中的真实 DOM 元素。
 * @param index - 元素在命中结果列表中的零基索引。
 * @returns 用于与预期列表对比的字符串标识。
 */
function observedKey(el: Element, index: number) {
  const product = el.closest('[data-item]')?.getAttribute('data-item')
  if (product) return product
  if (el.closest('.address-card')) return 'address'
  return el.getAttribute('data-key') || el.id || accessibleName(el) || 'node-' + (index + 1)
}

/**
 * 在当前浏览器文档中执行一次指纹匹配评估（对外挂载为 `window.runFixture`）。
 * 若提供了 `snapshot` 则先净化挂载；遇到 `waiting` 决策时最多轮询 1400ms 以覆盖异步延迟挂载场景。
 *
 * @param spec - 单次回归测试任务配置。
 * @returns 包含实际命中键列表、SDK 版本、候选/冲突诊断详情、决策结果、来源及耗时的结构化报告。
 */
async function evaluateCase({ fingerprint, snapshot, mode, highlight }: Spec) {
  // 深拷贝指纹对象，防止 `mountSnapshot` 改写 `scope` 污染调用方原始入参。
  const fp = structuredClone(fingerprint)
  if (snapshot) mountSnapshot(snapshot, fp)
  const adapter = createDOMAdapter(document)
  const plan = matcher.compile(fp)
  const start = performance.now()
  let result = await matcher.query(plan, adapter, mode || 'verify')
  // 异步渲染场景（如 330ms 后挂载商品）下按 40ms 步长轮询，直至就绪或达到 1400ms 超时上限。
  while (result.decision === 'waiting' && performance.now() - start < 1400) {
    await new Promise((r) => setTimeout(r, 40))
    result = await matcher.query(plan, adapter, mode || 'verify')
  }
  const actual = result.targets.map((ref, i) => {
    const el = adapter.resolve(ref)
    if (!el) throw Error('文档已变化')

    if (highlight && el instanceof HTMLElement) el.style.outline = '3px solid #3767ef'
    // 冻结 HTML 快照统一使用采集期注入的稳定属性 `data-ra-id` 作为节点身份。
    if (snapshot?.html) return el.getAttribute('data-ra-id') || 'unidentified-' + i
    // 静态现场以实际命中的模块标题作为业务标识，不能直接回填指纹内的期望值。
    const region = fp.region
    if (region?.heading && fp.target.cardinality === 'one' && el.matches(region.css)) {
      const title = [...el.querySelectorAll(region.heading.css)].find(visible)
      if (title?.textContent)
        return title.textContent.normalize('NFKC').trim().replace(/\s+/gu, ' ')
    }
    return observedKey(el, i)
  })
  return {
    actual,
    sdkVersion: result.sdkVersion,
    details: {
      signals: (fp.target?.signals ?? []).map(({ kind, weight }) => ({ kind, weight })),
      candidates:
        result.verification?.candidates?.slice(0, 32).map(({ ref, ...entry }, i) => {
          const node = adapter.resolve(ref)
          return {
            ...entry,
            key: node?.getAttribute('data-ra-id') || (node && observedKey(node, i)),
            label: node && accessibleName(node).slice(0, 100),
          }
        }) ?? [],
      conflicts: result.conflicts.slice(0, 20),
      missingUnits: result.missingUnits.slice(0, 50),
    },
    decision: result.decision,
    reason: result.reasonCode,
    source: result.source,
    durationMs: performance.now() - start,
    rawCount: result.verification?.rawCount,
    missingUnits: result.missingUnits,
  }
}

// 向全局窗口挂载测试评估与快照预览只读入口，供 Playwright / Electron `evaluate` 调用。
Object.defineProperty(window, 'runFixture', { value: evaluateCase })
Object.defineProperty(window, 'showFrozen', {
  value: (snapshot: Snapshot) => renderFrozen(snapshot, true),
})

// 以下人工标注处理器仅运行在隔离实验室环境中，不会执行任何来自被采集页面的脚本。
const marked = new Map<string, Element>()

/**
 * 在隔离页面中渲染冻结 HTML 快照并启用左键点选标注模式（对外挂载为 `window.markFrozen`）。
 * 初始会自动勾选 `snapshot.expected` 中的节点，并将首个标注节点滚动到视口中央。
 *
 * @param snapshot - 包含冻结 HTML 与初始预期 `data-ra-id` 列表的静态快照对象。
 */
function markFrozen(snapshot: Snapshot) {
  renderFrozen(snapshot)
  marked.clear()

  /**
   * 切换指定节点的橙色高亮标注状态并同步更新 `marked` 集合。
   *
   * @param node - 带有 `data-ra-id` 属性的 DOM 元素。
   */
  function toggle(node: Element) {
    const key = node.getAttribute('data-ra-id')
    if (!key || !(node instanceof HTMLElement || node instanceof SVGElement)) return
    if (marked.delete(key)) {
      node.style.removeProperty('outline')
      return
    }
    marked.set(key, node)
    node.style.setProperty('outline', '3px solid #f97316', 'important')
  }

  const selected = new Set(snapshot.expected)
  for (const node of document.querySelectorAll('[data-ra-id]')) {
    if (selected.has(node.getAttribute('data-ra-id')!)) toggle(node)
  }
  marked.values().next().value?.scrollIntoView({ block: 'center' })

  // 捕获阶段拦截左键按下事件：阻止原始链接/按钮默认交互，并优先归一到外层交互控件的 `data-ra-id`。
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 || !(e.target instanceof Element)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      const control = e.target.closest('button,a,input,select,textarea,[role=button],[role=link]')
      const node = control?.hasAttribute('data-ra-id') ? control : e.target.closest('[data-ra-id]')
      if (node) toggle(node)
    },
    true,
  )
}

Object.defineProperty(window, 'markFrozen', { value: markFrozen })
Object.defineProperty(window, 'readMarked', { value: () => Array.from(marked.keys()) })
