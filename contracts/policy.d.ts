// v2. http paths below relative to /api/v1. string IDs. JSON, unwrapped (no {data}).
export type Mask = 'transparent' | 'overlay' | 'blur'
export type Mode = 'specific' | 'position' | 'many' | 'condition'
export type TextFilterOp = 'contains' | 'equals' | 'notContains'
export type TextFilter = { op: TextFilterOp; value: string }
export type SelectorAssistInput = {
  intent: string
  url: string
  currentSelector?: string
  currentTextFilter?: TextFilter | null
  currentName?: string
  currentMask?: Mask
  currentPattern?: string
  selectedLayerId?: string
  pickedContextHtml?: string
  history?: { role: 'user' | 'assistant'; content: string }[]
}
export type SelectorAssistResult = {
  status: 'ready' | 'clarify' | 'update'
  selector?: string
  textFilter?: TextFilter | null
  name?: string
  reason: string
  question?: string
  mask?: Mask
  pattern?: string
  source: string
  traceId?: string
  /** 浏览器实时验证结果（由桌面端在单次验证后附带，不做自动重试） */
  liveCount?: number
  syntaxError?: string
  rule?: FP
}
export type Comparison = {
  css: string
  op: 'contains' | 'equals' | 'lt' | 'gt' | 'lte' | 'gte'
  value: string
  attribute?: string
}
export type Condition = Comparison & { and?: Comparison[] }
export type FP = Record<string, any> & { mode?: Mode; position?: number; condition?: Condition }
export type Snapshot = {
  html: string
  url: string
  viewport?: string
  crop?: string
  rect?: { x: number; y: number; width: number; height: number }
  expected: string[]
  truncated?: boolean
  [k: string]: any
}
// html inert. expected stable DOM keys data-ra-id. viewport & crop data:image/jpeg;base64,...
export type Policy = { id: string; envId: string; name: string; enabled: boolean }
export type Rule = {
  id: string
  policyId: string
  name: string
  pattern: string
  blockPage?: boolean
}
export type Target = {
  id: string
  ruleId: string
  name: string
  enabled: boolean
  mask: Mask
  fingerprint: FP
  url: string
  revision: number
}
export type Listing = {
  policies: Policy[]
  rules: Rule[]
  targets: Target[]
}
// GET /workspace returns the stable account workspace {id,name}; legacy owned IDs can resume.
// GET /studio?envId=... returns Listing, without snapshots.
// /policies /rules /targets are CRUD resources; target creates also include a snapshot.
// GET /targets/:id includes the current snapshot; POST /targets/:id/recapture replaces it.
// POST /analyze sends ConfigureRequest to the private analysis service.
// The desktop forwards policy.apply into the extension and receives live policy.status {ids}.

export type ResolutionIssue = {
  name: string
  code: 'stale' | 'sensitive' | 'surface' | 'limit' | 'unverified'
}

export type Correction = {
  reason: 'unverified' | 'stale' | 'structure' | 'incomplete'
  failedGroups: string[]
}

export type ConfigInput = {
  correction?: Correction
  intent: string
  url: string
  singleTarget?: boolean
  selectedLayerId?: string // Renderer-to-desktop only. Rediscover in the owning document.
  verifiedLayerId?: string // Renderer-to-desktop only. The current checked locator still selects this layer.
  selectedEvidenceId?: string // Renderer-to-desktop only. Verified while a transient target was open.
  reference?: { layerId?: string; evidenceId?: string } // Renderer-to-desktop only, separate from the draft.
  draft?: {
    pattern: string
    targets: Pick<Target, 'name' | 'mask' | 'fingerprint'>[]
    activeIndex: number
  }
  history?: { role: 'user' | 'assistant'; content: string }[]
}
export type IndexedElement = {
  kind?: 'region'
  parentId?: string
  id: string
  role: string
  name: string
  region: string
  context: string
  rect: { x: number; y: number; width: number; height: number }
}
export type CaptureAttestation = {
  snapshot: Snapshot
  report: { decision: string; count: number }
  visible: boolean
  selection: IndexedElement
  alternatives?: IndexedElement[]
  pick: { evidenceId: string; fingerprint: FP } & Record<string, unknown>
}
export type TargetGroup = { name: string; ids: string[] }
export type SelectionHint = Pick<IndexedElement, 'name' | 'role' | 'rect'> & { id?: string }
export type TargetChoice = { id: string; label: string }
export type AdviceStrategy = {
  mode: Mode
  position?: number | null
  take?: number | null
  contains?: string | null
  expandToCard?: boolean | null
}
export type Advice = {
  choices?: TargetChoice[]
  needsReference?: boolean
  traceId?: string // Assigned only by the desktop transport.
  status: 'found' | 'absent' | 'clarify' | 'update'
  groups: TargetGroup[]
  pattern?: string
  mask?: Mask
  reason: string
  question?: string
  source: string
  action?: 'append' | 'replace' | 'update' | 'remove'
  indices?: number[]
  strategy?: AdviceStrategy | null
}
export type ConfigureRequest = Omit<
  ConfigInput,
  'selectedLayerId' | 'verifiedLayerId' | 'selectedEvidenceId' | 'reference'
> & {
  operation: 'configure'
  snapshot: { viewport?: string }
  elements: IndexedElement[]
  selection?: SelectionHint
  reference?: SelectionHint
  truncated?: boolean
}
// POST /captures saves an entire draft atomically. Unchanged targets retain their own mask.
export type PageCapture = {
  envId: string
  url: string
  blockPage: true
  ruleName: string
  pattern: string
} & ({ policyId: string } | { policyName: string })

export type CaptureBatch = {
  envId: string
  policyId?: string
  policyName?: string
  ruleId?: string
  ruleName?: string
  pattern: string
  expectedPattern?: string
  scope?: 'current' | 'all'
  targets: (Pick<Target, 'name' | 'mask' | 'fingerprint' | 'url'> & {
    snapshot: Snapshot
    id?: string
    revision?: number
  })[]
}
export type BlindSpec = { id: string; name: string; instruction: string; url: string }
export interface BlindCase extends BlindSpec {
  html: string
  status: 'found' | 'absent' | 'clarify'
  expected: string[]
  urlTests?: [string, boolean][]
  separate?: boolean
  combine?: boolean
  archive: Advice
}
