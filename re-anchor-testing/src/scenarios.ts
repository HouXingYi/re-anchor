import type { FingerprintV1 } from '@re-anchor/matcher'

// 预期只由宿主读取。页面构建与 SDK 执行器都不引入此模块。
const originalKeys = ['CB-201', 'CH-065', 'PO-110']
const registry = [
  ['baseline', '逐行匹配', '排除收货信息中的同名按钮', originalKeys],
  ['position', '指定位置', '只选列表的第二件商品', ['CH-065']],
  ['stock', '库存条件', '库存不足 10 的商品才限制编辑', ['CB-201', 'PO-110']],
  ['reorder', '行序改变', '旧行号不能用作身份', originalKeys],
  ['growth', '新增商品', '第四行应自动纳入结果', [...originalKeys, 'AD-008']],
  ['drift', '样式改名', '原选择器失效，核验本地恢复', originalKeys],
  ['collision', '同数错配', '地址区混入，末行按钮类名更改', originalKeys],
  ['redesign', '结构改版', '保留失败证据，等待修复', originalKeys],
  ['duplicate', '行内歧义', '首行两个同名操作，禁止任意选择', originalKeys],
  ['deleted', '指定商品消失', '对照单项的原目标，禁止替选', []],
  ['empty', '显式空态', '列表为空且有空态证据', []],
  ['async', '延迟渲染', '列表挂载后再核对', originalKeys],
  ['shadow', '开放组件', '双层 Open Shadow DOM', originalKeys],
  ['load', '千行列表', '批量比对固定业务键', Array.from({ length: 1000 }, (_, i) => 'SKU-' + i)],
] as const
export const scenarios = registry.map(([id, name, description, expected]) => ({
  id,
  name,
  description,
  expected: [...expected],
  group: '履约订单',
}))
export function baseline(origin: string, id: string): FingerprintV1 {
  const single = id === 'deleted'
  return {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    ...(id === 'position'
      ? { mode: 'position' as const, position: 2 }
      : id === 'stock'
        ? {
            mode: 'condition' as const,
            condition: { css: '.stock', op: 'lt' as const, value: '10' },
          }
        : {}),
    intent:
      id === 'position'
        ? '限制第 2 行编辑'
        : id === 'stock'
          ? '限制库存不足 10 的商品编辑'
          : single
            ? '只选 CB-201'
            : '每行商品一个编辑按钮，排除地址',
    scope: {
      origin,
      pathPrefix: '/',
      roots:
        id === 'shadow'
          ? [
              { kind: 'openShadow', host: { css: '#goods' } },
              { kind: 'openShadow', host: { css: '.inner' } },
            ]
          : [],
    },
    region: { css: "[data-package='package-1']", cardinality: 'one' },
    units: { css: '[data-item]', unitKey: 'data-item' },
    ...(single
      ? { identity: { kind: 'unitKeyEquals', key: 'data-item', expected: 'CB-201' } }
      : {}),
    target: {
      cardinality: single ? 'one' : 'onePerUnit',
      css: ['.item-edit'],
      must: [{ kind: 'role', equals: 'button' }],
      exclude: [{ kind: 'ancestor', css: '.address-card' }],
      signals: [
        { kind: 'name', equals: '编辑', weight: 4 },
        { kind: 'attribute', name: 'data-op', equals: 'edit-item', weight: 3 },
        { kind: 'ancestor', css: '.product-row', weight: 3 },
      ],
    },
    verify: {
      ready: 'regionVisible',
      emptyCss: '.empty',
      coverage: single ? 'specifiedUnit' : 'eachUnit',
      empty: single ? 'reject' : 'requireEvidence',
    },
  }
}
