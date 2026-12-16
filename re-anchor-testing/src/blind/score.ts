import { matcher, createDOMAdapter } from '@re-anchor/matcher'
import { indexElements } from '../../../re-anchor-extension/src/discovery'
import { resolveGroups } from '../../../re-anchor-extension/src/resolve-groups'
import type { TargetGroup } from '../../../contracts/policy'

let nodes: Map<string, Element>
let layouts: ReturnType<typeof indexElements>['groups']
function indexBlind() {
  const index = indexElements(document)
  nodes = index.nodes
  layouts = index.groups
  return { elements: index.elements, truncated: index.truncated }
}

type Query = {
  expected: string[]
  groups: TargetGroup[]
  instruction: string
  separate?: boolean
  combine?: boolean
}
function signature(keys: string[]) {
  return JSON.stringify([...keys].sort())
}
async function scoreBlind({ expected, groups, instruction, separate, combine }: Query) {
  const byNode = new Map([...nodes].map(([key, node]) => [node, key]))
  const keys = expected.map((selector) => {
    const matches = Array.from(document.querySelectorAll(selector))
    if (!matches.length) throw Error('模拟页面与预期目标不一致')
    return matches.map((node) => byNode.get(node) || '未被索引')
  })
  const truth = keys.flat()
  const expectedGroups = separate ? truth.map((id) => [id]) : combine ? [truth] : keys
  const actual = groups.flatMap((g) => g.ids)
  const adapter = createDOMAdapter(document)
  const { picks, unresolved } = resolveGroups(groups, instruction, nodes, adapter, layouts)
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
    targetOK: signature(actual) === signature(truth),
    expectedGroups: expectedGroups.length,
    fingerprints: picks.length,
    groupOK:
      signature(expectedGroups.map(signature)) === signature(picks.map((p) => signature(p.ids))),
    fingerprintOK: truth.length
      ? !unresolved.length &&
        signature(rematched.map(signature)) === signature(expectedGroups.map(signature))
      : null,
  }
}
Object.defineProperty(window, 'indexBlind', { value: indexBlind })
Object.defineProperty(window, 'scoreBlind', { value: scoreBlind })
