/**
 * 本文件职责：
 * 浏览器端盲测评分与指纹回测桥接模块，向 `window` 暴露 `indexBlind`（页面元素索引构建）
 * 与 `scoreBlind`（分组解析、指纹生成与二次重匹配打分）两个全局方法。
 *
 * 在本地验证/回归测试中的作用：
 * 由 `src/browser/runner.ts` 副作用引入并打包进 `dist/runner.js`；
 * 在 `/blind` 合成页面内复用浏览扩展侧的 `indexElements` 与 `resolveGroups`，
 * 对离线归档回答或模型输出端到端校验目标节点命中率、分组拆分粒度与本地指纹回测一致性。
 */
import { matcher, createDOMAdapter } from '@re-anchor/matcher'
import { indexElements } from '../../../re-anchor-extension/src/discovery/discovery'
import { resolveGroups } from '../../../re-anchor-extension/src/discovery/resolve-groups'
import type { TargetGroup } from '../../../contracts/policy'

// 缓存最近一次 `indexBlind()` 扫描生成的“候选 ID -> 真实 DOM 元素”映射与版式分组信息。
let nodes: Map<string, Element>
let layouts: ReturnType<typeof indexElements>['groups']

/**
 * 对当前盲测文档执行扩展侧元素发现与索引（对外挂载为 `window.indexBlind`），
 * 缓存节点引用供随后的 `scoreBlind` 评分步骤使用。
 *
 * @returns 可序列化给模型或测试宿主的候选元素摘要列表及截断标志。
 */
function indexBlind() {
  const index = indexElements(document)
  nodes = index.nodes
  layouts = index.groups
  return { elements: index.elements, truncated: index.truncated }
}

/**
 * `scoreBlind` 接收的盲测评分入参结构。
 */
type Query = {
  /** 标准答案 CSS 选择器数组（每个选择器默认对应一个预期逻辑分组） */
  expected: string[]
  /** 模型输出或归档记录的目标分组列表 */
  groups: TargetGroup[]
  /** 用户的自然语言屏蔽指令，传递给 `resolveGroups` 参与意图解析 */
  instruction: string
  /** 为 `true` 时要求每个预期节点独立成组（如视频四联按钮分别生成独立指纹） */
  separate?: boolean
  /** 为 `true` 时要求所有预期节点合并为同一分组（如多条离散行共享条件指纹） */
  combine?: boolean
}

/**
 * 将字符串数组排序并序列化为顺序无关的集合签名，用于分组与目标集合等价性比较。
 *
 * @param keys - 待比较的标识数组。
 * @returns 排序后的 JSON 字符串签名。
 */
function signature(keys: string[]) {
  return JSON.stringify([...keys].sort())
}

/**
 * 对当前盲测页的分组结果执行全链路评分（对外挂载为 `window.scoreBlind`）：
 * 1. 通过标准答案选择器解析真实 DOM 节点并反查对应的索引 ID，按 `separate`/`combine` 规则构造预期分组；
 * 2. 调用扩展侧 `resolveGroups` 将待评估分组转换为本地 `FingerprintV1` 指纹；
 * 3. 使用 `@re-anchor/matcher` 在 `verify` 模式下逐一编译并重匹配每个指纹，比对实际命中集合与预期分组是否完全一致。
 *
 * @param query - 包含标准答案选择器、模型分组、自然语言指令及分组规则的评分请求。
 * @returns 含缺失项、多余项、未解析项及 `targetOK` / `groupOK` / `fingerprintOK` 三项核心判定指标的报告。
 */
async function scoreBlind({ expected, groups, instruction, separate, combine }: Query) {
  // 建立“DOM 节点 -> 索引 ID”的反向查找表，用于将标准答案节点与重匹配命中节点归一到同一 ID 空间。
  const byNode = new Map([...nodes].map(([key, node]) => [node, key]))
  const keys = expected.map((selector) => {
    const matches = Array.from(document.querySelectorAll(selector))
    if (!matches.length) throw Error('模拟页面与预期目标不一致')
    return matches.map((node) => byNode.get(node) || '未被索引')
  })
  const truth = keys.flat()
  // 按用例约束确定期望的分组结构：逐个拆分、全部合并，或保持每个选择器对应一组。
  const expectedGroups = separate ? truth.map((id) => [id]) : combine ? [truth] : keys
  const actual = groups.flatMap((g) => g.ids)
  const adapter = createDOMAdapter(document)
  const { picks, unresolved } = resolveGroups(groups, instruction, nodes, adapter, layouts)

  // 用真实匹配引擎回测生成的每条指纹，验证生成规则不仅选对 ID，而且能稳定复现命中。
  const rematched: string[][] = []
  for (const pick of picks) {
    const result = await matcher.query(matcher.compile(pick.fingerprint), adapter, 'verify')
    rematched.push(
      result.targets.map((ref) => {
        const node = adapter.resolve(ref)
        return (node && byNode.get(node)) || '未被索引'
      }),
    )
  }
  const missing = truth.filter((key) => !actual.includes(key))
  const extra = actual.filter((key) => !truth.includes(key))

  return {
    actual,
    expected: truth,
    missing,
    extra,
    unresolved,
    // 校验所有目标元素集合（忽略顺序）是否与标准答案完全一致。
    targetOK: signature(actual) === signature(truth),
    expectedGroups: expectedGroups.length,
    fingerprints: picks.length,
    // 校验解析出的分组划分（忽略组内和组间顺序）是否符合预期粒度。
    groupOK:
      signature(expectedGroups.map(signature)) === signature(picks.map((p) => signature(p.ids))),
    // 存在预期目标时校验无未解析项且指纹重匹配集合与预期分组一致；缺省/澄清用例无目标，返回 `null`。
    fingerprintOK: truth.length
      ? !unresolved.length &&
        signature(rematched.map(signature)) === signature(expectedGroups.map(signature))
      : null,
  }
}

Object.defineProperty(window, 'indexBlind', { value: indexBlind })
Object.defineProperty(window, 'scoreBlind', { value: scoreBlind })
