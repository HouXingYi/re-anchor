/**
 * 本文件职责：集中管理屏蔽方式/匹配模式文案映射、网址正则校验与生成、采集归属冲突判断及策略命中筛选逻辑。
 * 在界面/业务链路中的位置：位于 src/shared/utils/，被浏览工作台、采集配置/底部状态栏、策略管理列表及单元测试共同复用。
 */

import type { FP, Mode, Mask, Rule, Listing, Destination, Target } from '../../lib/contracts'

/** 新采集目标默认采用的屏蔽方式（遮罩屏蔽）。 */
export const defaultMask: Mask = 'overlay'

/** 屏蔽方式枚举到中文展示文案的映射表。 */
export const masks: Record<Mask, string> = {
  transparent: '透明屏蔽',
  overlay: '遮罩屏蔽',
  blur: '模糊屏蔽',
}

/** 基础匹配模式枚举到中文展示文案的映射表。 */
export const modes: Record<Mode, string> = {
  specific: '特定元素',
  position: '指定位置',
  many: '同类元素',
  condition: '按条件',
}

/**
 * 推导元素指纹的有效匹配模式：若指纹未显式记录 mode，则根据基数（cardinality）回退为特定元素或同类元素。
 *
 * @param fp 元素指纹对象
 */
export const modeOf = (fp: FP): Mode =>
  fp.mode ?? (fp.target?.cardinality === 'one' ? 'specific' : 'many')

/**
 * 将元素指纹转换为面向用户可读的「匹配范围」摘要文案。
 * 依次处理悬浮面板、按区域顺序前 N 项、网格卡位（单格/多格/整行/整列/整块）以及基础匹配模式。
 *
 * @param fp 元素指纹对象
 */
export function matchLabel(fp: FP) {
  if (fp.schemaVersion === 2 && fp.enginePolicy === 'css-v1') {
    if (fp.textFilter?.value) {
      const opLabel =
        fp.textFilter.op === 'equals'
          ? '等于'
          : fp.textFilter.op === 'notContains'
            ? '排除'
            : '包含'
      return 'CSS · ' + opLabel + '「' + fp.textFilter.value + '」'
    }
    return 'CSS 选择器'
  }
  if (fp.target?.popup) return fp.region?.css === fp.target.css[0] ? '整个悬浮面板' : '面板内元素'
  const grid = fp.target?.layoutGroup
  if (fp.target?.take && modeOf(fp) === 'many') return '按区域顺序 · 前 ' + fp.target.take + ' 项'
  if (!grid) return modes[modeOf(fp)]
  const side = grid.side === 'right' ? '大图右侧' : '大图左侧'
  if (grid.cells?.length) {
    const cells: { row: number; column: number }[] = grid.cells
    const positions = cells
      .slice(0, 3)
      .map(({ row, column }) => '第 ' + row + ' 行第 ' + column + ' 列')
    if (cells.length > positions.length) positions.push('等 ' + cells.length + ' 处')
    return side + ' · ' + positions.join('、')
  }
  const position =
    (grid.row ? '第 ' + grid.row + ' 行' : '') + (grid.column ? '第 ' + grid.column + ' 列' : '')
  return side + ' · ' + (position || grid.rows + ' 行 × ' + grid.columns + ' 列整块')
}

/**
 * 校验网址正则表达式的合法性并测试其是否匹配目标网址。
 * 限制空表达式、超长（>4096 字符）表达式以及非法正则语法。
 *
 * @param pattern 待测试的网址正则表达式
 * @param url 用于匹配的完整网址字符串
 * @returns matches 是否命中及 error 错误提示（合法时为空串）
 */
export function testPattern(pattern: string, url: string) {
  if (!pattern.trim()) return { matches: false, error: '请填写网址正则' }
  if (pattern.length > 4096) return { matches: false, error: '正则最多 4096 个字符' }
  try {
    return { matches: new RegExp(pattern).test(url), error: '' }
  } catch {
    return { matches: false, error: '正则语法错误，请检查括号、转义符与量词。' }
  }
}

/**
 * 将完整网址转义为精确匹配该地址（含协议、端口、查询参数与 Hash）的正则表达式。
 *
 * @param url 原始完整网址
 */
export const exactPattern = (url: string) =>
  '^' + url.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&') + '$'

/**
 * 从策略数据中筛选出所有能匹配当前网址的网址规则。
 *
 * @param data 工作台策略/规则/目标全量清单
 * @param url 当前页面完整网址
 */
export const urlRules = (data: Listing, url: string) =>
  data.rules.filter((rule) => !rule.blockPage && testPattern(rule.pattern, url).matches)

/**
 * 检查当前打开的页面与外部带入的采集归属（指定规则或重采目标）是否存在冲突。
 * 只有绑定了具体规则或待替换目标时才会限制起始页面；自由采集或仅指定策略时允许在新页面新建规则。
 *
 * @param data 工作台策略清单
 * @param url 当前浏览器所在网址
 * @param destination 指定的保存归属上下文
 * @returns 存在冲突时返回错误说明与可选的可跳转原网址；无冲突时返回 undefined
 */
export function captureConflict(
  data: Listing,
  url: string,
  destination: Destination,
): { message: string; original?: string } | undefined {
  const { policyId, replace } = destination
  const ruleId = replace?.ruleId ?? destination.ruleId
  if (policyId && !data.policies.some((p) => p.id === policyId))
    return { message: '关联的策略已删除，请取消关联后重新采集。' }
  if (!ruleId) return
  const rule = data.rules.find((r) => r.id === ruleId && (!policyId || r.policyId === policyId))
  if (!rule || (replace && !data.targets.some((t) => t.id === replace.id && t.ruleId === ruleId)))
    return { message: '关联的规则或目标已删除，请取消关联后重新采集。' }
  const matches = (value: string) => testPattern(rule.pattern, value).matches
  if (matches(url)) return
  const original = replace
    ? replace.url
    : data.targets.find((t) => t.ruleId === ruleId && matches(t.url))?.url
  return {
    message:
      '当前网址不符合「' + rule.name + '」。请打开符合规则的页面，或取消关联后采集其他页面。',
    original: original && matches(original) ? original : undefined,
  }
}

/**
 * 根据当前网址与入口传入的保存去向，推导默认推荐归属的策略 ID 与规则 ID。
 * 若用户显式指定了规则或待替换目标则严格保留；否则在匹配当前网址的规则中按策略范围优选。
 *
 * @param data 工作台策略清单
 * @param url 当前页面网址
 * @param selected 入口携带的归属上下文
 */
export function suggestDestination(data: Listing, url: string, selected: Destination) {
  const matched = urlRules(data, url)
  const rule =
    data.rules.find(
      (row) => !row.blockPage && row.id === (selected.replace?.ruleId ?? selected.ruleId),
    ) ?? matched.find((row) => !selected.policyId || row.policyId === selected.policyId)
  return {
    policyId: rule?.policyId ?? selected.policyId ?? data.policies[0]?.id ?? '',
    ruleId: rule?.id ?? '',
  }
}

/**
 * 计算当前网址下真正生效的屏蔽目标列表：要求所属策略已启用、规则命中当前网址且目标自身开关已开启。
 *
 * @param data 工作台策略清单
 * @param url 当前页面网址
 */
export function activeTargets(data: Listing, url: string) {
  const enabled = new Set(data.policies.filter((p) => p.enabled).map((p) => p.id))
  const rules = new Map(
    urlRules(data, url)
      .filter((r) => enabled.has(r.policyId))
      .map((r) => [r.id, r]),
  )
  return data.targets.filter((t) => t.enabled && rules.has(t.ruleId))
}

/**
 * 反查某个屏蔽目标所属的网址规则和顶层访问策略。
 *
 * @param data 工作台策略清单
 * @param target 屏蔽目标实体
 */
export function parentOf(data: Listing, target: Target) {
  const rule = data.rules.find((item) => item.id === target.ruleId)
  return { rule, policy: data.policies.find((item) => item.id === rule?.policyId) }
}

/**
 * 生成下拉框中展示的规则名称：若该规则匹配当前页面网址，则在前缀标出勾选符号。
 *
 * @param rule 网址规则实体
 * @param url 当前页面网址
 */
export function ruleLabel(rule: Rule, url: string) {
  return (testPattern(rule.pattern, url).matches ? '✓ ' : '') + rule.name
}
