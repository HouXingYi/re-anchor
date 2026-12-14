import type { Fingerprint, SnapshotNode, Snapshot, Fixture } from '../contracts'
import { defaultURL } from '../studio/navigation'
import { compare } from '../cases/metrics'

export const products = [
  ['CB-201', '编织充电线 · 深海蓝', '2', '39.00'],
  ['CH-065', '旅行快充头 · 雪白', '1', '128.00'],
  ['PO-110', '收纳袋 · 砂岩灰', '1', '49.00'],
]
const keys = products.map((p) => p[0])

export function productFingerprint(key?: string): Fingerprint {
  return {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    intent: key
      ? '仅识别商品 ' + key + ' 的编辑按钮'
      : '每件商品一个编辑按钮，排除收货信息，包含新增商品',
    scope: { origin: new URL(defaultURL).origin, roots: [], pathPrefix: '/' },
    region: { css: '[data-package]' },
    units: { css: '[data-item]', unitKey: 'data-item' },
    ...(key ? { identity: { expected: key } } : {}),
    target: {
      cardinality: key ? 'one' : 'onePerUnit',
      css: ['.item-edit'],
      signals: [{ kind: 'attribute', name: 'data-op', equals: 'edit-item' }],
      exclude: [{ kind: 'ancestor', css: '.address-card' }],
    },
    verify: {
      coverage: key ? 'specifiedUnit' : 'eachUnit',
      empty: 'reject',
      ready: 'regionVisible',
    },
  }
}

export function matchProducts(fp: Fingerprint) {
  const root = document.querySelector('.demo-goods')
  if (!root) throw Error('页面尚未就绪')
  const raw = Array.from(root.querySelectorAll(fp.target.css[0]))
  const items = raw
    .filter((el) => el.matches('[data-op="edit-item"]'))
    .map((el) => el.closest('[data-item]')!.getAttribute('data-item')!)
    .filter((id) => !fp.identity || id === fp.identity.expected)
  const diff = compare(fp.identity ? [fp.identity.expected] : keys, items)!
  return {
    count: items.length,
    rawCount: raw.length,
    decision: diff.exact ? 'matched' : 'mismatch',
    missingUnits: diff.missing,
    items,
    source: 'direct',
    sdkVersion: 'demo',
    documentEpoch: 'demo',
    contextRevision: 1,
  }
}
export const fixtures: Fixture[] = [
  {
    id: 'baseline',
    name: '逐行匹配',
    description: '排除收货信息区域的编辑按钮',
    expected: keys,
    group: '履约订单',
  },
  {
    id: 'growth',
    name: '新增商品',
    description: '新增行应自动纳入结果',
    expected: [...keys, 'AD-008'],
    group: '履约订单',
  },
  {
    id: 'collision',
    name: '同数错配',
    description: '漏选一件商品且多选地址按钮',
    expected: keys,
    group: '履约订单',
  },
]
export function runFixture(
  id: string,
  fingerprint?: Fingerprint,
  snapshot?: { tree: SnapshotNode },
) {
  const start = performance.now()
  const rows = id === 'growth' ? [...keys, 'AD-008'] : keys
  const expected = fixtures.find((f) => f.id === id)?.expected || []
  const actual = snapshot
    ? snapshot.tree.children
        .map((node) => node.attrs['data-item'])
        .filter((s) => s && (!fingerprint?.identity || s === fingerprint.identity.expected))
    : id === 'collision'
      ? ['CB-201', 'CH-065', 'address']
      : rows.slice()
  return {
    id,
    actual,
    expected,
    passed: !!compare(expected, actual)?.exact,
    source: 'direct',
    decision: 'matched',
    durationMs: performance.now() - start,
  }
}

export function samplePage(): Snapshot {
  const children = keys.map((key) => ({ tag: 'div', attrs: { 'data-item': key }, children: [] }))
  return {
    count: children.length + 1,
    truncated: false,
    sdkVersion: 'demo',
    tree: { tag: 'section', attrs: {}, children },
  }
}
