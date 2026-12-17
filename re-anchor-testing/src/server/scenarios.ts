/**
 * 本文件职责：
 * 定义合成履约订单测试站点的 14 个标准验证场景注册表（`scenarios`）以及基准指纹工厂（`baseline`）。
 *
 * 在本地验证/回归测试中的作用：
 * 作为唯一维护场景预期业务键（`expected`）和标准 `FingerprintV1` 指纹的数据源，
 * 仅由测试宿主（如 `test/fixtures.test.cjs` 和桌面端集成测试）读取；
 * 合成页面渲染代码与匹配器 SDK 执行器均不引入本模块，避免被测逻辑接触标准答案。
 */
import type { FingerprintV1 } from '@re-anchor/matcher'

// 基准商品列表对应的原始业务键顺序，供大多数回归场景复用为标准预期。
const originalKeys = ['CB-201', 'CH-065', 'PO-110']

/**
 * 合成验证场景清单：
 * 每项依次为 `[场景 ID, 中文名称, 场景说明, 预期命中的业务键列表]`，
 * 覆盖逐行匹配、定位/条件筛选、行序变动、增删、类名漂移、同数错配、改版、歧义、空态、异步、双层 Shadow DOM 与千行压力场景。
 */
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

/**
 * 面向测试运行器与测试面板导出的结构化场景列表。
 */
export const scenarios = registry.map(([id, name, description, expected]) => ({
  id,
  name,
  description,
  expected: [...expected],
  group: '履约订单',
}))

/**
 * 为指定场景生成对应的基准 `FingerprintV1` 指纹配置。
 *
 * @param origin - 合成测试站点的来源地址（如 `http://127.0.0.1:4173`），用于绑定指纹生效域名作用域。
 * @param id - 场景标识（如 `baseline`、`position`、`stock`、`deleted`、`shadow` 等）。
 * @returns 符合匹配器引擎规范的 `FingerprintV1` 指纹对象。
 */
export function baseline(origin: string, id: string): FingerprintV1 {
  // `deleted` 场景用于校验“单一指定目标消失时必须拒绝替选”，因此采用单项基数与精确身份断言。
  const single = id === 'deleted'
  return {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    // 按场景附加定位模式：位置筛选（第 2 项）或数值条件筛选（库存 < 10）。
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
      // `shadow` 场景需要穿透 `#goods` 与 `.inner` 两层 Open Shadow Root 才能访问商品列表。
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
    // 单项场景额外声明 unitKey 精确比对，禁止命中列表中的其他商品。
    ...(single
      ? { identity: { kind: 'unitKeyEquals', key: 'data-item', expected: 'CB-201' } }
      : {}),
    target: {
      cardinality: single ? 'one' : 'onePerUnit',
      css: ['.item-edit'],
      must: [{ kind: 'role', equals: 'button' }],
      // 显式排除收货信息卡片内的同名“编辑”按钮，防止同数错配。
      exclude: [{ kind: 'ancestor', css: '.address-card' }],
      // 多维加权特征信号：用于在类名漂移（drift）时支持本地语义恢复。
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
