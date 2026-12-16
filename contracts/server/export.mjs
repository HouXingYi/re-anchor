import { readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

// The same Spring routes can be inspected after Maven tests, without starting the desktop
// or running a migration against the user's database.
async function discover() {
  if (process.argv.includes('--from-test')) {
    const file = new URL('../../re-anchor-server/target/spring-openapi.json', import.meta.url)
    return JSON.parse(await readFile(file, 'utf8'))
  }
  const response = await fetch(
    'http://127.0.0.1:' + (process.env.RA_API_PORT || 18080) + '/api/v1/openapi',
    { headers: { 'X-ReAnchor-Client': 're-anchor-electron', 'X-Request-Id': randomUUID() } },
  )
  if (!response.ok) throw Error('无法读取运行中的业务 API')
  return response.json()
}
const discovered = await discover()
const ref = (name) => ({ $ref: '#/components/schemas/' + name })
const str = { type: 'string' },
  int = { type: 'integer' },
  bool = { type: 'boolean' },
  number = { type: 'number' }
const date = { type: 'string', format: 'date-time' }
const id = { type: 'string', pattern: '^[A-Za-z0-9_:.-]{1,96}$' }
const values = (...items) => ({ type: 'string', enum: items })
const opt = (schema) => ({ anyOf: [schema, { type: 'null' }] })
const arr = (items) => ({ type: 'array', items })
const obj = (properties = {}, required = '') => ({
  type: 'object',
  properties,
  ...(required ? { required: required.split(' ') } : {}),
})
const name = { type: 'string', minLength: 1, maxLength: 160 }
const url = { type: 'string', format: 'uri', maxLength: 8192 }
const pattern = { type: 'string', minLength: 1, maxLength: 4096 }
const mask = values('transparent', 'overlay', 'blur')
const mode = values('specific', 'position', 'many', 'condition')
const image = { type: 'string', pattern: '^data:image/(jpeg|png);base64,' }
const comparison = obj(
  {
    css: str,
    op: values('contains', 'equals', 'lt', 'gt', 'lte', 'gte'),
    value: str,
    attribute: str,
  },
  'css op value',
)
const evidence = { snapshot: ref('Snapshot'), fingerprint: ref('Fingerprint') }
const batchSize = { minItems: 1, maxItems: 32 }
// The Java service forwards the configure turn without translating or persisting it.
const agentModel = (model) => ({ $ref: '../agent/openapi.json#/components/schemas/' + model })
const targetInfo = {
  ruleId: id,
  name,
  enabled: bool,
  mask,
  url,
  appearance: ref('Appearance'),
  fingerprint: ref('Fingerprint'),
}
const targetFields = {
  ...targetInfo,
  id,
  revision: int,
  hits: int,
  visits: int,
  health: opt({ type: 'integer', minimum: 0, maximum: 100 }),
  lastHitAt: opt(date),
}
const targetRequired = 'id ruleId name enabled mask url appearance fingerprint revision hits visits'
const replacement = { revision: int, ...evidence, appearance: ref('Appearance'), url }
const caseFields = { id, name, source: values('snapshot', 'healing') }
const reportFields = { envId: id, sdkVersion: str, results: { ...arr(obj()), minItems: 1 } }
const nickname = { type: 'string', minLength: 1, maxLength: 32 }
const schemas = {
  Login: obj({ name: nickname }, 'name'),
  User: obj({ id, name: nickname }, 'id name'),
  Session: obj(
    { id, name: nickname, token: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
    'id name token',
  ),
  LoggedOut: obj({ ok: { const: true } }, 'ok'),
  BookmarkInput: obj({ name, url }, 'name url'),
  Bookmark: obj({ id, name, url, createdAt: date }, 'id name url createdAt'),
  BookmarkPage: obj(
    { items: arr(ref('Bookmark')), page: int, size: int, total: int },
    'items page size total',
  ),
  BookmarkMatch: obj({ bookmark: opt(ref('Bookmark')) }, 'bookmark'),
  Health: obj({ status: { const: 'UP' } }, 'status'),
  Capabilities: obj(
    {
      name,
      protocolVersion: int,
      schemaVersion: int,
      enginePolicy: str,
      aiAvailable: bool,
      mode: values('fixture', 'external', 'off'),
      schemaVersions: arr(int),
      enginePolicies: arr(str),
    },
    'mode aiAvailable',
  ),
  Error: obj(
    { code: str, message: str, requestId: str, retryable: bool, currentRev: int },
    'code message requestId retryable',
  ),
  Deleted: obj({ id, state: str }, 'id'),
  Name: obj({ name }, 'name'),
  Environment: obj({ id, name, partitionKey: str, state: str }, 'id name partitionKey state'),
  Fingerprint: { $ref: '../fingerprint/v1.schema.json' },
  Appearance: obj({ kind: values('page', 'region', 'none'), css: str, reason: str }, 'kind'),
  Comparison: { ...comparison, additionalProperties: false },
  Condition: obj(
    { ...comparison.properties, and: { ...arr(ref('Comparison')), maxItems: 3 } },
    'css op value',
  ),
  Snapshot: obj(
    {
      html: str,
      url,
      viewport: image,
      crop: image,
      rect: obj({ x: number, y: number, width: number, height: number }, 'x y width height'),
      expected: arr(str),
      truncated: bool,
    },
    'html url expected',
  ),
  Capture: obj(evidence, 'fingerprint snapshot'),
  CaptureTarget: {
    ...obj({ ...replacement, id, name, mask }, 'name mask url appearance fingerprint snapshot'),
    dependentRequired: { id: ['revision'], revision: ['id'] },
  },
  CaptureBatch: {
    ...obj(
      {
        envId: id,
        policyId: id,
        policyName: name,
        ruleId: id,
        ruleName: name,
        pattern,
        expectedPattern: pattern,
        scope: {
          ...values('current', 'all'),
          default: 'current',
          description: '修改共享网址时，current 仅移动本批目标，all 也修改其余目标的生效网址。',
        },
        targets: { ...arr(ref('CaptureTarget')), ...batchSize },
      },
      'envId pattern targets',
    ),
    allOf: [
      { anyOf: [{ required: ['policyId'] }, { required: ['policyName'] }] },
      { anyOf: [{ required: ['ruleId'] }, { required: ['ruleName'] }] },
    ],
    dependentRequired: { ruleId: ['policyId'] },
  },
  CaptureResult: obj(
    { policy: ref('Policy'), rule: ref('Rule'), targets: { ...arr(ref('Target')), ...batchSize } },
    'policy rule targets',
  ),
  Policy: obj({ id, envId: id, name, enabled: bool }, 'id envId name enabled'),
  NewPolicy: obj({ envId: id, name }, 'envId name'),
  EditPolicy: obj({ name, enabled: bool }),
  Rule: obj({ id, policyId: id, name, pattern }, 'id policyId name pattern'),
  NewRule: obj({ policyId: id, name, pattern }, 'policyId name pattern'),
  EditRule: obj({ name, pattern }),
  Target: obj(targetFields, targetRequired),
  TargetDetail: obj(
    { ...targetFields, snapshot: ref('Snapshot'), report: obj() },
    targetRequired + ' snapshot',
  ),
  NewTarget: obj(
    { ...targetInfo, ...evidence },
    'ruleId name mask url appearance fingerprint snapshot',
  ),
  EditTarget: obj({ name, enabled: bool, mask, appearance: ref('Appearance') }),
  Repair: obj(
    { ...replacement, report: obj() },
    'revision fingerprint snapshot appearance url report',
  ),
  Recapture: obj(replacement, 'revision fingerprint snapshot appearance url'),
  Observation: obj(
    { targetId: id, opportunityId: { type: 'string', maxLength: 128 }, revision: int, hit: bool },
    'targetId opportunityId revision hit',
  ),
  Recorded: obj({ recorded: bool, health: int }, 'recorded'),
  Todo: obj({ id, targetId: id, reason: str }, 'id targetId reason'),
  SavedCase: obj(caseFields, 'id name source'),
  NewCase: obj({ envId: id, name, mask, ...evidence, report: obj() }, 'envId name mask snapshot'),
  CaseLabels: {
    ...obj({ expected: { ...arr(id), uniqueItems: true } }, 'expected'),
    additionalProperties: false,
  },
  CaseDetail: obj(
    {
      ...caseFields,
      mask,
      ...evidence,
      before: ref('Capture'),
      report: obj(),
      envId: id,
      createdAt: date,
    },
    'id name source mask snapshot',
  ),
  NewReport: obj(reportFields, 'envId sdkVersion results'),
  Report: obj({ ...reportFields, id, createdAt: date }, 'id envId sdkVersion results createdAt'),
  Listing: obj(
    {
      policies: arr(ref('Policy')),
      rules: arr(ref('Rule')),
      targets: arr(ref('Target')),
      todos: arr(ref('Todo')),
      cases: arr(ref('SavedCase')),
    },
    'policies rules targets todos cases',
  ),
  ConfigureInput: agentModel('ConfigureInput'),
  ConfigureResult: agentModel('ConfigureResult'),
  AnalysisRequest: { oneOf: [ref('AnalyzeInput'), ref('ConfigureInput')] },
  AnalysisResponse: { oneOf: [ref('Analysis'), ref('ConfigureResult')] },
  AnalyzeInput: obj(
    {
      operation: values('capture', 'repair', 'test'),
      intent: str,
      url,
      ...evidence,
      candidates: arr(obj({ name: str, fingerprint: ref('Fingerprint') }, 'name fingerprint')),
      before: ref('Capture'),
    },
    'operation intent url snapshot candidates',
  ),
  Analysis: obj(
    {
      intent: str,
      pattern,
      appearance: ref('Appearance'),
      candidateIndex: int,
      mode,
      position: int,
      condition: ref('Condition'),
      css: str,
      confidence: number,
      reason: str,
      risks: arr(str),
      source: str,
      question: str,
    },
    'intent pattern appearance candidateIndex mode confidence reason risks source',
  ),
}
const map = {
  'POST /login': [
    'login',
    'Login',
    'Session',
    '首次使用昵称创建账号，同名进入已有账号。昵称不验证身份。会话有效期为 30 天。',
  ],
  'GET /me': ['me', null, 'User', '读取当前会话的账号'],
  'POST /logout': ['logout', null, 'LoggedOut', '注销本次登录，不影响其他客户端'],
  'GET /health': ['apiHealth', null, 'Health', '检查策略数据库是否可用'],
  'GET /capabilities': ['capabilities', null, 'Capabilities', '获取 SDK 与 AI 服务可用性'],
  'GET /environments': ['environments', null, 'Environment[]', '读取浏览器环境'],
  'GET /bookmarks': ['bookmarks', null, 'BookmarkPage', '分页检索当前账号的常用网站'],
  'GET /bookmarks/matches/{hash}': ['matchBookmark', null, 'BookmarkMatch', '通过网址摘要查询收藏'],
  'POST /bookmarks': ['createBookmark', 'BookmarkInput', 'Bookmark', '收藏网页'],
  'PATCH /bookmarks/{id}': ['updateBookmark', 'BookmarkInput', 'Bookmark', '修改收藏名称和网址'],
  'DELETE /bookmarks/{id}': ['removeBookmark', null, 'LoggedOut', '移除收藏'],
  'POST /environments': ['createEnvironment', 'Name', 'Environment', '创建独立的浏览器环境'],
  'GET /environments/{id}': ['environment', null, 'Environment', '读取环境及其分区'],
  'PATCH /environments/{id}': ['renameEnvironment', 'Name', 'Environment', '重命名环境'],
  'DELETE /environments/{id}': [
    'deleteEnvironment',
    null,
    'Deleted',
    '在分区已清理且没有关联策略时删除环境和实验室数据',
  ],
  'GET /studio': [
    'studio',
    null,
    'Listing',
    '按环境读取策略、URL 规则、指纹、待办和用例摘要，不读取快照',
  ],
  'POST /policies': ['createPolicy', 'NewPolicy', 'Policy', '新建停用的访问策略'],
  'PATCH /policies/{id}': ['editPolicy', 'EditPolicy', 'Policy', '重命名或启停策略'],
  'DELETE /policies/{id}': [
    'deletePolicy',
    null,
    'Deleted',
    '删除策略及其 URL 规则与目标，保留独立用例',
  ],
  'POST /rules': ['createRule', 'NewRule', 'Rule', '添加匹配完整 URL 的正则表达式'],
  'PATCH /rules/{id}': ['editRule', 'EditRule', 'Rule', '修改规则，匹配范围变化时重新统计'],
  'DELETE /rules/{id}': ['deleteRule', null, 'Deleted', '删除规则及其目标'],
  'POST /captures': [
    'saveCaptureBatch',
    'CaptureBatch',
    'CaptureResult',
    '原子保存已验证的草稿，包含策略、网址、目标及快照，最多 32 个目标且请求不超过 16 MiB',
  ],
  'POST /targets': ['createTarget', 'NewTarget', 'Target', '保存目标指纹和预览确认后的静态快照'],
  'GET /targets/{id}': ['targetDetail', null, 'TargetDetail', '读取目标、快照与最近一次修复报告'],
  'PATCH /targets/{id}': [
    'editTarget',
    'EditTarget',
    'Target',
    '修改目标名称、屏蔽模式、启停状态或出现条件',
  ],
  'DELETE /targets/{id}': ['deleteTarget', null, 'Deleted', '删除目标、快照与关联的待办和统计'],
  'POST /targets/{id}/sample': ['saveSample', null, 'SavedCase', '把当前目标独立保存为采集用例'],
  'POST /targets/{id}/repair': [
    'confirmRepair',
    'Repair',
    'Target',
    '确认修复后原子保存前后对照用例、覆盖当前指纹和快照、重置统计及待办',
  ],
  'POST /targets/{id}/recapture': [
    'recapture',
    'Recapture',
    'Target',
    '手动重采覆盖，不生成自愈用例',
  ],
  'POST /observations': [
    'observe',
    'Observation',
    'Recorded',
    '记录唯一出现机会，允许同一次机会从未命中更正为命中',
  ],
  'DELETE /todos/{id}': ['ignoreTodo', null, 'Deleted', '忽略本次连续未命中的提醒'],
  'POST /cases': [
    'createCase',
    'NewCase',
    'SavedCase',
    '独立保存采集样本，失败样本可省略指纹并留空预期节点',
  ],
  'PATCH /cases/{id}': [
    'labelCase',
    'CaseLabels',
    'SavedCase',
    '仅修改独立采集用例的预期节点，自愈档案只读',
  ],
  'GET /cases/{id}': ['caseDetail', null, 'CaseDetail', '读取独立的采集或自愈用例'],
  'DELETE /cases/{id}': ['deleteCase', null, 'Deleted', '删除实验室用例'],
  'GET /reports': ['reports', null, 'Report[]', '读取当前环境的 SDK 测试结果'],
  'POST /reports': ['recordReport', 'NewReport', 'Report', '记录一次测试及相关 SDK 版本'],
  'POST /analyze': [
    'analyze',
    'AnalysisRequest',
    'AnalysisResponse',
    '按需处理一次草稿对话、采集、修复或 AI 测试请求，不自动写入策略',
  ],
}
const doc = {
  openapi: '3.1.0',
  info: { title: 'Re:Anchor · 业务服务', version: '3.0.0' },
  servers: [{ url: 'http://127.0.0.1:18080' }],
  paths: {},
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
    schemas,
    parameters: {},
    responses: {},
  },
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
    if (isApi && !map[key]) throw Error('缺少接口说明 ' + key)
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
    const schema = result.endsWith('[]') ? arr(ref(result.slice(0, -2))) : ref(result)
    const traceHeaders = {
      'X-RA-Trace': {
        description: '可选的模型调用回执，Base64URL 编码的 JSON',
        schema: { type: 'string', maxLength: 5120 },
      },
    }
    const tracing = operationId === 'analyze'
    group[verb] = {
      summary,
      operationId,
      ...(!isApi || key === 'POST /login' || key === 'GET /health' ? { security: [] } : {}),
      parameters,
      ...(body ? { requestBody: { required: true, content: json(ref(body)) } } : {}),
      responses: {
        200: {
          description: '成功',
          content: json(schema),
          ...(tracing ? { headers: traceHeaders } : {}),
        },
        default: tracing
          ? { ...doc.components.responses.Failure, headers: traceHeaders }
          : { $ref: '#/components/responses/Failure' },
      },
    }
  }
}
if (seen.size !== Object.keys(map).length) throw Error('未找到所有已声明路由')
await writeFile(new URL('./openapi.json', import.meta.url), JSON.stringify(doc, null, 2) + '\n')
console.log(seen.size + ' API operations exported')
