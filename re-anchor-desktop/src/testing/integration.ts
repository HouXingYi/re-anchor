/**
 * @file 隔离环境后端集成与内置匹配/盲测全量回归套件（Electron 主进程测试套件）。
 *
 * 【本文件职责】
 * 在隔离测试环境（`RA_ALLOW_TEST_DATA=1`、夹具模式模型与临时数据库）中串行校验：
 * 1. 账号登录、工作区获取、策略创建（默认停用）/查询/删除等后端主接口连通性；
 * 2. 全部内置匹配回归场景（`scenarios`），确认仅 `redesign` 与 `duplicate` 为预期拒识，其余全部精确命中；
 * 3. 全部无点选专项盲测归档回放（`blindList`）以及一次真实走夹具模型服务的端到端盲测。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（由 `electron . --ra-smoke --ra-integration` 启动）。
 * - 上游调用方：`main.ts`（及 `deploy/local.mjs --check` 自动化验收脚本）。
 * - 下游依赖：`shared/common.ts`（`api`）、`app/account.ts`（`account`）、`testing/test-fixtures.ts`、`testing/test-blind.ts`。
 */
import assert = require('node:assert/strict')
import { api } from '../shared/common'
import { account } from '../app/account'
import { runCases, startFixtures, scenarios } from './test-fixtures'
import { blindList, runBlind } from './test-blind'

/**
 * 执行隔离验收集成测试：校验策略 API、匹配引擎场景回归与无点选盲测套件。
 * 要求环境变量 `RA_ALLOW_TEST_DATA === '1'` 且后端运行在 `fixture` 模型模式，避免污染正式数据。
 */
export async function integrate() {
  assert.equal(process.env.RA_ALLOW_TEST_DATA, '1')
  await account('account.login', '隔离验收', () => {})
  assert.equal((await api('/capabilities')).mode, 'fixture')
  const site = await startFixtures(0)
  try {
    const env = await api('/workspace')
    const policy = await api('/policies', 'POST', { envId: env.id, name: '临时规则' })
    assert.equal(policy.enabled, false)
    const listing = await api('/studio?envId=' + env.id)
    assert.equal(listing.policies[0].id, policy.id)
    await api('/policies/' + policy.id, 'DELETE')
    // 全量执行内置匹配器场景，校验只有预期拒识项（结构改版、同名歧义）未通过。
    const failed: string[] = []
    for (const { id } of scenarios) {
      const result = await runCases(site.origin, { id })
      assert.equal(result.id, id)
      assert.ok(result.sdkVersion)
      if (!result.passed) failed.push(id)
    }
    assert.deepEqual(
      failed,
      ['redesign', 'duplicate'],
      '结构改版与同名歧义为预期拒识，其余必须命中正确对象',
    )
    // 执行全部无点选归档盲测，核验状态、目标、分组、URL 正则与指纹评分。
    for (const { id } of blindList) {
      const replay = await runBlind(site.origin, id, false)
      assert.equal(replay.status, replay.expectedStatus, id)
      assert.ok(
        replay.targetOK && replay.groupOK && replay.urlOK && replay.fingerprintOK !== false,
        id,
      )
    }
    // 额外走一遍夹具模型实时链路验证 `/analyze` 联调正常。
    const mock = await runBlind(site.origin, 'v3', true)
    assert.equal(mock.source, 'fixture')
    assert.ok(mock.urlOK)
    console.log('隔离环境策略与内置回归', scenarios.length, '项，未通过项', failed)
  } finally {
    site.close()
  }
}
