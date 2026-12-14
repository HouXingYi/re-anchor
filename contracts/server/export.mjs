import { writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

// Spring MVC supplies the route inventory, path/query parameters and HTTP methods.
// These declarations refine ObjectNode payloads into concrete transport schemas.
const response = await fetch(
  'http://127.0.0.1:' + (process.env.RA_API_PORT || 18080) + '/api/v1/openapi',
  {
    headers: { 'X-ReAnchor-Client': 're-anchor-electron', 'X-Request-Id': randomUUID() },
  },
)
if (!response.ok) throw Error('无法读取运行中的业务 API')
const discovered = await response.json()
const ref = (type) => ({ $ref: '#/components/schemas/' + type })
const str = { type: 'string' },
  int = { type: 'integer' },
  bool = { type: 'boolean' }
const date = { type: 'string', format: 'date-time' }
const id = { type: 'string', pattern: '^[A-Za-z0-9_:.-]{1,96}$' }
const digest = { type: 'string', pattern: '^[a-f0-9]{64}$' }
const values = (...items) => ({ type: 'string', enum: items })
const opt = (schema) => ({ anyOf: [schema, { type: 'null' }] })
const arr = (items, maxItems) => ({ type: 'array', items, maxItems })
const obj = (properties = {}, required = '') => ({
  type: 'object',
  properties,
  ...(required ? { required: required.split(' ') } : {}),
})
const variant = (...items) => ({ oneOf: items })
const fp = { $ref: '../fingerprint/v1.schema.json' }
const yes = { const: true }
const owner = { clientInstanceId: id, workspaceEpoch: { type: 'integer', minimum: 0 } }
const session = 'clientInstanceId workspaceEpoch'
const risk = values('read', 'unknown', 'possibleWrite')
const obs = {
  decision: values('matched', 'waiting', 'empty', 'uncertain', 'mismatch', 'unavailable'),
  source: values('direct', 'local', 'none'),
  count: int,
  hitCount: int,
  rawCount: int,
  sdkVersion: str,
  documentId: str,
  documentEpoch: str,
  contextRevision: int,
  reasonCode: str,
  missingUnits: arr(str),
  conflicts: arr(obj()),
  verification: obj({ unitCount: opt(int), coveredUnits: arr(str), excluded: arr(obj()) }),
  rawDiff: obj(),
  finalDiff: obj(),
}
const path = {
  envId: id,
  name: str,
  startUrl: { type: 'string', format: 'uri' },
  steps: arr(ref('Step'), 128),
  fingerprint: fp,
  riskRevision: int,
  ready: {},
  parameters: {},
  originalIntent: str,
}
const publish = { expectedRev: opt(int), parentRevision: opt(int), confirmed: yes }
const revision = {
  ...path,
  revision: int,
  taskId: id,
  parentRev: opt(int),
  pathDigest: digest,
  confirmedAt: date,
  reason: values('PUBLISH', 'ROLLBACK', 'REPAIR'),
  draftId: opt(id),
  evidenceId: opt(id),
}
const schedule = {
  enabled: bool,
  cadence: values('monthly', 'weekly', 'daily', 'custom'),
  days: { type: 'integer', minimum: 1, maximum: 3650 },
  zone: { type: 'string', example: 'Asia/Shanghai' },
  anchor: { type: 'string', example: '2026-01-31T09:00:00' },
}
const grant = {
  taskId: id,
  envId: id,
  mode: values('once', 'schedule', 'validation'),
  pathDigest: digest,
  riskReview: opt(arr(obj({ stepNo: int, risk }, 'stepNo risk'))),
}
const transition = {
  ...owner,
  status: values(
    'RUNNING',
    'PAUSED',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'INTERRUPTED',
    'OUTCOME_UNKNOWN',
    'REVIEWED',
  ),
  stepNo: int,
  decision: str,
  reasonCode: str,
  hitCount: opt(int),
  targetChecked: bool,
  observation: ref('Observation'),
  message: str,
  confirmed: bool,
  historyPassed: bool,
}
const sample = {
  name: str,
  source: values('fixture', 'snapshot'),
  description: str,
  fixture: id,
  snapshot: variant(
    ref('Tree'),
    obj({ tree: ref('Tree'), truncated: { const: false }, count: int, sdkVersion: str }, 'tree'),
  ),
  fingerprint: fp,
  steps: arr(ref('Step')),
  expected: arr(str),
  expectedDecision: str,
  capabilities: {},
  actual: arr(str),
}
const report = {
  caseId: id,
  version: int,
  stage: str,
  durationMs: { type: 'number', minimum: 0 },
  decision: str,
  reason: str,
  reasonCode: str,
  actual: opt(arr(str)),
  raw: obj(),
  sdkVersion: str,
}
const repair = { runId: id, positionKey: id, fingerprint: fp, diff: obj(), reasonCode: str }
const ai = { context: { $ref: '../agent/openapi.json#/components/schemas/Context' } }
const operation = values('suggestIntent', 'compileIntent', 'assessPath', 'repair')
const schemas = {
  Error: obj(
    { requestId: str, code: str, message: str, retryable: bool, currentRev: int, stepNo: int },
    'requestId code message retryable',
  ),
  Health: obj({ status: { const: 'UP' } }, 'status'),
  Capabilities: obj(
    {
      name: str,
      protocolVersion: int,
      schemaVersion: int,
      enginePolicy: str,
      aiAvailable: bool,
      mode: values('off', 'fixture', 'external'),
      schemaVersions: arr(int),
      enginePolicies: arr(str),
    },
    'protocolVersion schemaVersion enginePolicy aiAvailable mode',
  ),
  Name: obj({ name: { type: 'string', minLength: 1, maxLength: 160 } }, 'name'),
  Environment: obj(
    { id, name: str, partitionKey: id, state: values('ACTIVE', 'DELETED') },
    'id state',
  ),
  Step: obj(
    {
      id,
      action: values(
        'click',
        'fill',
        'select',
        'key',
        'hover',
        'scroll',
        'wait',
        'change',
        'press',
        'input',
        'navigate',
      ),
      intent: str,
      risk,
      locator: fp,
      value: str,
      after: arr(obj({ kind: str, css: str, value: str, scope: obj() }, 'kind')),
    },
    'action locator',
  ),
  DraftInput: obj(
    { ...path, taskId: id, expectedRev: int, documentEpoch: str, contextRevision: int },
    'envId name',
  ),
  EditDraft: obj(
    { ...path, expectedDraftRevision: int, documentEpoch: str, contextRevision: int },
    'expectedDraftRevision',
  ),
  Draft: obj(
    {
      ...path,
      id,
      draftId: id,
      taskId: id,
      draftRevision: int,
      baseRevision: int,
      candidateHash: digest,
      status: str,
    },
    'id draftId taskId draftRevision candidateHash',
  ),
  Observation: obj(obs),
  Evidence: obj(
    {
      ...obs,
      decision: { const: 'matched' },
      hitCount: { type: 'integer', minimum: 1 },
      candidateHash: digest,
    },
    'decision sdkVersion hitCount documentId',
  ),
  Proof: obj(
    { ...obs, decision: { const: 'matched' }, draftRevision: int, candidateHash: digest },
    'decision draftRevision candidateHash sdkVersion',
  ),
  ProofReceipt: obj({ id, draftId: id, evidenceId: id }, 'id draftId evidenceId'),
  Publish: variant(
    obj(
      { ...path, ...publish, evidence: ref('Evidence') },
      'envId name startUrl fingerprint evidence confirmed',
    ),
    obj(
      { ...publish, draftId: id, evidenceId: id, documentEpoch: str, contextRevision: int },
      'draftId evidenceId confirmed',
    ),
  ),
  Rollback: obj(
    { expectedRev: int, revision: int, confirmed: yes },
    'expectedRev revision confirmed',
  ),
  Revision: obj(revision, 'taskId revision pathDigest name startUrl steps fingerprint'),
  Task: obj(
    { ...revision, id, activeRev: int, grants: arr(ref('Grant')), schedule: ref('Schedule') },
    'id taskId activeRev envId name',
  ),
  GrantInput: obj(
    {
      ...grant,
      mode: values('once', 'schedule'),
      confirmed: yes,
      riskReview: arr(obj({ stepNo: int, risk }, 'stepNo risk')),
    },
    'taskId mode pathDigest confirmed',
  ),
  Grant: obj(
    {
      ...grant,
      id,
      grantId: id,
      state: values('ACTIVE', 'REVOKED', 'CONSUMED'),
      issuedAt: date,
      revokedAt: opt(date),
      consumedRun: opt(id),
    },
    'id state',
  ),
  ScheduleInput: obj(schedule, 'enabled'),
  Schedule: obj({ ...schedule, taskId: id, nextAt: date }, 'taskId enabled nextAt'),
  Pending: obj(
    {
      taskId: id,
      name: str,
      envId: id,
      revision: int,
      grantId: opt(id),
      firstDue: date,
      lastDue: date,
      blockedReason: opt(str),
      pathDigest: digest,
    },
    'taskId envId revision grantId firstDue lastDue blockedReason',
  ),
  Session: obj(
    { ...owner, workspace: values('browse', 'replay', 'cases', 'testing') },
    session + ' workspace',
  ),
  Control: obj({
    clientInstanceId: opt(id),
    workspaceEpoch: opt(int),
    workspace: opt(str),
    activeRun: opt(id),
    lastHeartbeat: opt(date),
  }),
  Recovery: obj(
    {
      control: ref('Control'),
      activeRun: ref('Run'),
      repairs: arr(ref('Repair')),
      pendingRuns: arr(ref('Pending')),
    },
    'control repairs pendingRuns',
  ),
  Claim: obj(
    {
      ...owner,
      taskId: id,
      grantId: id,
      trigger: values('manual', 'schedule'),
      expectedRev: int,
      envId: id,
    },
    session + ' taskId grantId',
  ),
  Transition: obj(transition, session + ' status'),
  StepEvent: obj(
    {
      ...owner,
      event: values('DISPATCH_INTENT', 'SENT', 'VERIFIED'),
      evidence: obj(),
      durationMs: int,
      documentEpoch: str,
    },
    session + ' event',
  ),
  StepReceipt: obj(
    { runId: id, stepNo: int, status: str, dispatchAllowed: bool, replayed: bool },
    'runId stepNo status dispatchAllowed',
  ),
  Run: obj(
    {
      ...revision,
      ...transition,
      id,
      runId: id,
      taskId: id,
      revision: int,
      stepNo: opt(int),
      reasonCode: opt(str),
      decision: opt(str),
      total: int,
      startedAt: date,
      finishedAt: opt(date),
      riskReview: arr(obj({ stepNo: int, risk }, 'stepNo risk')),
      trigger: values('manual', 'schedule', 'validation'),
      grantId: id,
      repairId: opt(id),
      stepEvents: arr(
        obj({
          stepNo: int,
          status: str,
          events: arr(obj({ at: date, event: str, evidence: obj() })),
        }),
      ),
    },
    'runId taskId revision status targetChecked hitCount',
  ),
  RepairInput: obj(
    {
      ...repair,
      contextComplete: yes,
      objectExists: yes,
      localRecoveryFailed: yes,
      explicitRetry: bool,
    },
    'runId positionKey fingerprint contextComplete objectExists localRecoveryFailed',
  ),
  Repair: obj(
    {
      ...repair,
      id,
      repairId: id,
      taskId: id,
      baseRevision: int,
      proofRunId: opt(id),
      publishedRev: opt(int),
      status: values('PENDING', 'VALIDATING', 'VERIFIED', 'ACCEPTED', 'REJECTED', 'STALE'),
      candidateHash: digest,
      incidentKey: digest,
    },
    'id taskId status',
  ),
  Validation: obj({ ...owner, confirmed: yes, expectedRev: int }, session + ' confirmed'),
  Decision: obj({ confirmed: yes, decision: values('accept', 'reject') }, 'decision confirmed'),
  Tree: obj(
    {
      tag: str,
      attrs: { type: 'object', additionalProperties: str },
      children: arr(ref('Tree')),
      text: str,
    },
    'tag attrs children',
  ),
  CaseInput: obj(sample, 'name source expected'),
  CaseEdit: obj({ ...sample, expectedVersion: int }, 'expectedVersion'),
  Case: obj(
    {
      ...sample,
      id,
      caseId: id,
      version: int,
      snapshotDigest: opt(digest),
      snapshotState: opt(str),
      versions: arr(ref('Case')),
    },
    'id caseId name source version expected',
  ),
  Batch: obj(
    {
      caseIds: { ...arr(id, 100), minItems: 1, uniqueItems: true },
      seed: {},
      sdkVersion: str,
      enginePolicy: str,
      environment: {},
      versions: { type: 'object', additionalProperties: int },
    },
    'caseIds',
  ),
  ReportInput: obj(report, 'caseId actual'),
  Result: obj(
    {
      ...report,
      correct: arr(str),
      missing: arr(str),
      extra: arr(str),
      passed: bool,
      status: values('PASSED', 'FAILED', 'NOT_APPLICABLE'),
    },
    'caseId version actual passed status',
  ),
  Suite: obj(
    {
      id,
      suiteId: id,
      status: values('RUNNING', 'COMPLETED'),
      createdAt: date,
      cases: arr(ref('Case')),
      results: arr(ref('Result')),
    },
    'id suiteId status cases results',
  ),
  JobInput: obj(
    { ...ai, operation, draftId: id, draftRevision: int, runId: id },
    'operation context',
  ),
  NextTurn: obj({ ...ai, turn: int, toolCallId: id }, 'turn context'),
  Job: obj(
    {
      id,
      jobId: id,
      turn: int,
      operation,
      mode: str,
      status: values(
        'QUEUED',
        'RUNNING',
        'FAILED',
        'CANCELLED',
        'STALE',
        'COMPLETED',
        'WAITING_USER',
        'WAITING_PREVIEW',
      ),
      result: opt(
        obj({
          kind: str,
          mode: str,
          intent: str,
          question: str,
          suggestions: arr(str),
          candidates: arr(obj()),
          risks: arr(obj()),
        }),
      ),
      errorCode: opt(str),
    },
    'id jobId status turn operation',
  ),
  Any: obj(),
}

// [operationId, body schema, response schema, semantics]. Operation IDs of
// writes also identify entries under GET /commands/{operation}/{key}.
const map = {
  'GET /health': ['apiHealth', null, 'Health', '本机业务服务与数据库健康状态'],
  'GET /capabilities': ['capabilities', null, 'Capabilities', '协商指纹版本和推理模式'],
  'GET /environments': ['environments', null, 'Environment[]', '读取活动环境'],
  'GET /environments/{id}': ['environment', null, 'Environment', '读取环境详情'],
  'POST /environments': ['createEnvironment', 'Name', 'Environment', '新建独立浏览器分区标识'],
  'PATCH /environments/{id}': [
    'renameEnvironment',
    'Name',
    'Environment',
    '修改展示名，保持分区不变',
  ],
  'DELETE /environments/{id}': [
    'deleteEnvironment',
    null,
    'Environment',
    '无关联任务并确认已清理分区时才能删除',
  ],
  'POST /drafts': ['createDraft', 'DraftInput', 'Draft', '保存采集草稿，返回任务 ID 和候选摘要'],
  'GET /drafts/{id}': ['draft', null, 'Draft', '读取草稿'],
  'PUT /drafts/{id}': ['updateDraft', 'EditDraft', 'Draft', '修改草稿并使既有证据过期'],
  'POST /drafts/{id}/evidence': [
    'addEvidence',
    'Proof',
    'ProofReceipt',
    '提交当前页面已核验的匹配结果，携带 documentId 或 documentEpoch 及 hitCount 或 count',
  ],
  'GET /tasks': ['tasks', null, 'Task[]', '按环境获取已发布任务及活动授权'],
  'GET /tasks/{id}': ['task', null, 'Task', '读取生效任务与执行路径'],
  'GET /tasks/{id}/revisions': ['revisions', null, 'Revision[]', '按修订号倒序读取版本'],
  'GET /tasks/{id}/bundle': ['bundle', null, 'Fingerprint', '导出指定或当前版本的目标指纹'],
  'POST /tasks/{id}/revisions': [
    'publishRevision',
    'Publish',
    'Task',
    '使用草稿证据发布，或原子保存新草稿、证据和首版。新任务的 id 可填 new，已有任务需带当前父版本',
  ],
  'POST /tasks/{id}/rollback': [
    'rollbackRevision',
    'Rollback',
    'Task',
    '复制指定历史内容并追加新版本',
  ],
  'POST /grants': [
    'createGrant',
    'GrantInput',
    'Grant',
    '用户确认风险后为生效路径签发单次或定时授权',
  ],
  'POST /grants/{id}/revoke': ['revokeGrant', 'Any', 'Grant', '撤销活动授权'],
  'PUT /tasks/{id}/schedule': [
    'configureSchedule',
    'ScheduleInput',
    'Schedule',
    '配置本地日历计划。默认 monthly 和 Asia/Shanghai，custom 须指定 days',
  ],
  'GET /pending-runs': ['pendingRuns', null, 'Pending[]', '按首次到期排序，每个任务最多一条待办'],
  'PUT /control/session': ['heartbeat', 'Session', 'Control', '报告工作区代次与心跳'],
  'GET /control/recovery': ['recovery', null, 'Recovery', '恢复执行槽、待执行项和未决修复'],
  'GET /commands/{operation}/{key}': [
    'receipt',
    null,
    'Any',
    '查询已提交的业务结果，步骤回执不会再授予点击许可',
  ],
  'POST /runs': ['claimRun', 'Claim', 'Run', '在回放工作区消费单次授权或领取到期记录'],
  'GET /runs': ['runs', null, 'Run[]', '按任务筛选最近 200 次运行，省略执行路径和步骤事件'],
  'GET /runs/{id}': ['run', null, 'Run', '查看冻结修订、动作日志与验证观察'],
  'POST /runs/{id}/steps/{no}/events': [
    'recordStep',
    'StepEvent',
    'StepReceipt',
    '从第 1 步依次写入意图、已发送、已验证。仅首次意图成功且 dispatchAllowed 为真时具有本次动作许可',
  ],
  'POST /runs/{id}/transitions': [
    'transitionRun',
    'Transition',
    'Run',
    '报告暂停、继续、停止或终态。目标未经验证时命中数为空。未决动作须人工核实并 confirmed=true 才能 REVIEWED',
  ],
  'GET /repairs': ['repairs', null, 'Repair[]', '按任务读取修复记录'],
  'GET /repairs/{id}': ['repair', null, 'Repair', '查看原始差异和复验凭据'],
  'POST /repairs': [
    'createRepair',
    'RepairInput',
    'Repair',
    '为确证的定位异常创建待审修复。positionKey 为 target 或失败步骤 ID',
  ],
  'POST /repairs/{id}/validations': [
    'validateRepair',
    'Validation',
    'Run',
    '授予临时验证许可，从入口复验修订后的完整路径',
  ],
  'POST /repairs/{id}/decisions': [
    'decideRepair',
    'Decision',
    'Repair',
    '人工拒绝或接受已复验的候选。接受追加版本并重新校验路径授权',
  ],
  'GET /cases': ['cases', null, 'Case[]', '读取最新用例元数据和快照状态，树仅按需加载'],
  'GET /cases/{id}': ['caseDetail', null, 'Case', '读取完整历史、当前版及可用快照树'],
  'POST /cases': [
    'createCase',
    'CaseInput',
    'Case',
    '登记 fixture 标识或保存 snapshot 静态树。现场版本需提供基准指纹',
  ],
  'POST /cases/{id}/versions': ['createCaseVersion', 'CaseEdit', 'Case', '追加现场或独立预期版本'],
  'GET /suites': ['suites', null, 'Suite[]', '读取历史批次与差异摘要'],
  'GET /suites/{id}': ['suite', null, 'Suite', '读取批次冻结的用例版本、快照和结果'],
  'POST /suites': ['createSuite', 'Batch', 'Suite', '按明确版本或当前版本冻结输入'],
  'POST /suites/{id}/results': [
    'submitResult',
    'ReportInput',
    'Suite',
    '按独立预期逐对象检查错选、漏选、重复。actual=null 时记录不适用',
  ],
  'POST /ai-jobs': ['createJob', 'JobInput', 'Job', '异步分析。repair 必须指定失败运行 runId'],
  'GET /ai-jobs/{id}': ['job', null, 'Job', '轮询任务和已核对关联字段的结果'],
  'POST /ai-jobs/{id}/turns': [
    'nextTurn',
    'NextTurn',
    'Job',
    '在等待用户或预览时续接，传入当前轮次和完整脱敏上下文',
  ],
  'POST /ai-jobs/{id}/cancel': ['cancelJob', 'Any', 'Job', '终止后不再接受迟到结果'],
}
schemas.Fingerprint = fp
const doc = {
  openapi: '3.1.0',
  info: { title: 'Re:Anchor · 业务服务', version: '1.0.0' },
  servers: [{ url: 'http://127.0.0.1:18080' }],
  paths: {},
  components: { schemas, parameters: {}, responses: {} },
}
for (const [name, schema] of [
  ['X-ReAnchor-Client', { const: 're-anchor-electron' }],
  ['X-Request-Id', str],
  ['Idempotency-Key', str],
]) {
  doc.components.parameters[name] = { name, in: 'header', required: true, schema }
}
const json = (schema) => ({ 'application/json': { schema } })
doc.components.responses.Failure = {
  description: '业务校验失败、并发冲突或依赖不可用',
  content: json(ref('Error')),
}
const seen = new Set()
for (const path of Object.keys(discovered.paths).sort()) {
  const item = discovered.paths[path]
  const group = (doc.paths[path] = {})
  for (const [verb, method] of Object.entries(item)) {
    const isApi = path.startsWith('/api/v1/')
    const key = verb.toUpperCase() + ' ' + path.slice('/api/v1'.length)
    const [operationId, body, result, summary] = isApi
      ? map[key]
      : [path === '/health' ? 'health' : 'actuatorHealth', null, 'Health', '本机健康探针']
    if (isApi) seen.add(key)
    if (Boolean(body) !== Boolean(method.requestBody)) throw Error('请求体不匹配 ' + key)
    const params = isApi
      ? ['X-ReAnchor-Client', 'X-Request-Id', ...(verb === 'get' ? [] : ['Idempotency-Key'])]
      : []
    const parameters = [
      ...(method.parameters || []),
      ...params.map((k) => ({ $ref: '#/components/parameters/' + k })),
    ]
    const ok = method.responses['202'] ? '202' : '200'
    const schema = result.endsWith('[]') ? arr(ref(result.slice(0, -2))) : ref(result)
    group[verb] = {
      summary,
      operationId,
      parameters,
      ...(body ? { requestBody: { required: true, content: json(ref(body)) } } : {}),
      responses: {
        [ok]: { description: ok === '202' ? '已入队' : '成功', content: json(schema) },
        default: { $ref: '#/components/responses/Failure' },
      },
    }
  }
}
if (seen.size !== Object.keys(map).length) throw Error('未找到所有已声明路由')
await writeFile(new URL('./openapi.json', import.meta.url), JSON.stringify(doc, null, 2) + '\n')
console.log(seen.size + ' API operations exported')
