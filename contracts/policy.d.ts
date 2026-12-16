// v2. http paths below relative to /api/v1. string IDs. JSON, unwrapped (no {data}).
export type Mask = 'transparent' | 'overlay' | 'blur'
export type Appearance = { kind: 'page' | 'region' | 'none'; css?: string; reason?: string }
export type Mode = 'specific' | 'position' | 'many' | 'condition'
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
export type Rule = { id: string; policyId: string; name: string; pattern: string }
export type Target = {
  id: string
  ruleId: string
  name: string
  enabled: boolean
  mask: Mask
  fingerprint: FP
  appearance: Appearance
  url: string
  revision: number
  health?: number | null
  hits: number
  visits: number
  lastHitAt?: string
}
export type Todo = { id: string; targetId: string; reason: string }
export type SavedCase = { id: string; name: string; source: 'snapshot' | 'healing' }
export type Listing = {
  policies: Policy[]
  rules: Rule[]
  targets: Target[]
  todos: Todo[]
  cases: SavedCase[]
}
// GET /studio?envId=... => Listing, no snapshots
// /policies /rules /targets => POST with fields above except id & computed fields (target include snapshot), return created obj
// PATCH /policies/:id /rules/:id /targets/:id partial user fields; DELETE same paths
// POST /targets/:id/recapture {revision,fingerprint,appearance,snapshot,url} => Target; no case
// GET /targets/:id => Target & {snapshot:Snapshot;report?:object}
// POST /targets/:id/repair {revision,fingerprint,appearance,snapshot,report,url} => Target. save healing Case atomically.
// POST /targets/:id/sample {} => SavedCase; GET /cases/:id => SavedCase & {snapshot:Snapshot;fingerprint:FP;before?:{snapshot:Snapshot;fingerprint:FP};report?:object;mask:Mask}; DELETE /cases/:id
// POST /observations {targetId,revision,opportunityId:string,hit:boolean} dedup true upgrades false
// DELETE /todos/:id ignores; GET /reports?envId=... => Report[]; POST /reports {envId,sdkVersion,results:any[]} => Report (plus id,createdAt)
// GET/POST /environments and DELETE /environments/:id as existing
// POST /analyze => synchronous 90s passthrough to Python POST /analyze, no fields removed
export type AnalyzeInput = {
  operation: 'capture' | 'repair' | 'test'
  intent: string
  url: string
  snapshot: Snapshot
  fingerprint?: FP
  candidates: { name: string; fingerprint: FP }[]
  before?: { snapshot: Snapshot; fingerprint: FP }
}
export type Analysis = {
  intent: string
  pattern: string
  appearance: Appearance
  candidateIndex: number
  mode: Mode
  position?: number
  condition?: Condition
  css?: string
  confidence: number
  reason: string
  risks: string[]
  source: string
  question?: string
}
// IPC: same api, workspace.set('browse'|'policies'|'healing'|'testing'), view.*, environment.clear, capture.pick/cancel + picked event as before
// matcher.preview({fingerprint}) => Evidence, matcher.clear, matcher.block({enabled,mode:Mask}), matcher.propose({fingerprint})=>{candidates:...}
// capture.snapshot({fingerprint}) => Snapshot, uses current preview for expected. extension -> desktop returns without images
// policy.apply({targets:(Target & {pattern:string})[]}) desktop -> main extension, extension events policy.observation (POST /observations payload), policy.status {ids:string[]} active hits
// testing.list as existing fixture[], testing.run({id:string,source:'fixture'|'snapshot'|'healing',fingerprint?:FP}) => TestResult as before & {sdkVersion,details?:any}
// testing.ai({id}) => TestResult with {analysis}, testing.show({id,source}) shows fixture or highlights current stored snapshot; testing.hide. snapshot.show({snapshot}) shows inert in view bounds; snapshot.hide restores previous page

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
  draft?: {
    pattern: string
    targets: Pick<Target, 'name' | 'mask' | 'fingerprint' | 'appearance'>[]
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
export type TargetGroup = { name: string; ids: string[] }
export type TargetChoice = { id: string; label: string }
export type Advice = {
  choices?: TargetChoice[]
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
  appearance?: Appearance
}
export type ConfigureRequest = ConfigInput & {
  operation: 'configure'
  snapshot: Snapshot
  candidates: []
  elements: IndexedElement[]
  truncated?: boolean
}
// POST /captures saves an entire draft atomically. Unchanged targets retain their own mask.
export type CaptureBatch = {
  envId: string
  policyId?: string
  policyName?: string
  ruleId?: string
  ruleName?: string
  pattern: string
  expectedPattern?: string
  scope?: 'current' | 'all'
  targets: (Pick<Target, 'name' | 'mask' | 'appearance' | 'fingerprint' | 'url'> & {
    snapshot: Snapshot
    id?: string
    revision?: number
  })[]
}
export type CaseInput = {
  envId: string
  name: string
  mask: Mask
  snapshot: Snapshot
  fingerprint?: FP
  report?: object
}
// POST /cases accepts CaseInput; PATCH /cases/:id accepts {expected:string[]} for independent samples.
export type BlindSpec = { id: string; name: string; instruction: string; url: string }
export type BlindResult = {
  id: string
  status: string
  source: string
  durationMs: number
  reason: string
  targetOK: boolean
  groupOK: boolean
  urlOK: boolean
  fingerprintOK: boolean | null
  actual: string[]
  expected: string[]
  missing: string[]
  extra: string[]
  groups: TargetGroup[]
  expectedGroups: number
  pattern?: string
  urls: { url: string; expected: boolean; actual: boolean }[]
  unresolved: string[]
  expectedStatus: string
  fingerprints: number
  truncated: boolean
}

export interface BlindCase extends BlindSpec {
  html: string
  status: 'found' | 'absent' | 'clarify'
  expected: string[]
  urlTests?: [string, boolean][]
  separate?: boolean
  combine?: boolean
  archive: Advice
}

export type Review = { verdict: 'accepted' | 'rejected' | 'skipped'; reason: string }
export type ModelCall = {
  mode: 'external' | 'fixture' | 'off'
  provider: string
  model: string
  attempted: boolean
  requestId?: string
  completionId?: string
  inputTokens?: number
  outputTokens?: number
  httpStatus?: number
  connectionRetries?: 0 | 1
  networkError?: 'connect_timeout' | 'connect' | 'tls' | 'proxy' | 'dns' | 'read_timeout' | 'read' | 'write' | 'protocol' | 'pool_timeout' | 'other'
  elapsedMs: number
  content?: string
  truncated?: boolean
  errorCode?: string
}
export type TraceEntry = {
  id: string
  operation: 'configure' | 'capture' | 'repair' | 'test' | 'blind'
  startedAt: string
  durationMs?: number
  status: 'pending' | 'ok' | 'failed' | 'interrupted'
  modelCall?: ModelCall
  error?: string
  review?: Review
}
export type TraceList = { records: TraceEntry[]; warning?: string }
