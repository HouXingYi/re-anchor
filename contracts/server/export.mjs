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
const image = { type: 'string', pattern: '^data:image/(jpeg|png);base64,' }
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
  fingerprint: ref('Fingerprint'),
}
const targetFields = {
  ...targetInfo,
  id,
  revision: int,
}
const targetRequired = 'id ruleId name enabled mask url fingerprint revision'
const replacement = { revision: int, ...evidence, url }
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
  Workspace: obj({ id, name }, 'id name'),
  Fingerprint: { $ref: '../fingerprint/v1.schema.json' },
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
  CaptureTarget: {
    ...obj({ ...replacement, id, name, mask }, 'name mask url fingerprint snapshot'),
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
  TargetDetail: obj({ ...targetFields, snapshot: ref('Snapshot') }, targetRequired + ' snapshot'),
  NewTarget: obj({ ...targetInfo, ...evidence }, 'ruleId name mask url fingerprint snapshot'),
  EditTarget: obj({ name, enabled: bool, mask }),
  Recapture: obj(replacement, 'revision fingerprint snapshot url'),
  Listing: obj(
    {
      policies: arr(ref('Policy')),
      rules: arr(ref('Rule')),
      targets: arr(ref('Target')),
    },
    'policies rules targets',
  ),
  ConfigureInput: agentModel('ConfigureInput'),
  ConfigureResult: agentModel('ConfigureResult'),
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
  'GET /workspace': ['workspace', null, 'Workspace', '解析账号主工作区，允许恢复同账号的旧工作区'],
  'GET /workspace/{id}': ['ownedWorkspace', null, 'Workspace', '读取本账号下可用的工作区'],
  'GET /bookmarks': ['bookmarks', null, 'BookmarkPage', '分页检索当前账号的常用网站'],
  'GET /bookmarks/matches/{hash}': ['matchBookmark', null, 'BookmarkMatch', '通过网址摘要查询收藏'],
  'POST /bookmarks': ['createBookmark', 'BookmarkInput', 'Bookmark', '收藏网页'],
  'PATCH /bookmarks/{id}': ['updateBookmark', 'BookmarkInput', 'Bookmark', '修改收藏名称和网址'],
  'DELETE /bookmarks/{id}': ['removeBookmark', null, 'LoggedOut', '移除收藏'],
  'GET /studio': ['studio', null, 'Listing', '读取指定工作区的策略、URL 规则与目标指纹'],
  'POST /policies': ['createPolicy', 'NewPolicy', 'Policy', '新建停用的访问策略'],
  'PATCH /policies/{id}': ['editPolicy', 'EditPolicy', 'Policy', '重命名或启停策略'],
  'DELETE /policies/{id}': ['deletePolicy', null, 'Deleted', '删除策略及其 URL 规则、目标和快照'],
  'POST /rules': ['createRule', 'NewRule', 'Rule', '添加匹配完整 URL 的正则表达式'],
  'PATCH /rules/{id}': ['editRule', 'EditRule', 'Rule', '修改规则名称或完整 URL 表达式'],
  'DELETE /rules/{id}': ['deleteRule', null, 'Deleted', '删除规则及其目标'],
  'POST /captures': [
    'saveCaptureBatch',
    'CaptureBatch',
    'CaptureResult',
    '原子保存已验证的草稿，包含策略、网址、目标及快照，最多 32 个目标且请求不超过 16 MiB',
  ],
  'POST /targets': ['createTarget', 'NewTarget', 'Target', '保存目标指纹和预览确认后的静态快照'],
  'GET /targets/{id}': ['targetDetail', null, 'TargetDetail', '读取目标与当前快照'],
  'PATCH /targets/{id}': ['editTarget', 'EditTarget', 'Target', '修改目标名称、屏蔽模式或启停状态'],
  'DELETE /targets/{id}': ['deleteTarget', null, 'Deleted', '删除目标与快照'],
  'POST /targets/{id}/recapture': [
    'recapture',
    'Recapture',
    'Target',
    '按当前修订替换目标指纹和快照',
  ],
  'POST /analyze': [
    'analyze',
    'ConfigureInput',
    'ConfigureResult',
    '按需分析一次采集对话并返回结构化建议',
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
