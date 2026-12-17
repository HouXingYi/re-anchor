import assert = require('node:assert/strict')
import { api } from './common'
import { account } from './account'
import { runCases, startFixtures, scenarios } from './test-fixtures'
import { blindList, runBlind } from './test-blind'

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
    for (const { id } of blindList) {
      const replay = await runBlind(site.origin, id, false)
      assert.equal(replay.status, replay.expectedStatus, id)
      assert.ok(
        replay.targetOK && replay.groupOK && replay.urlOK && replay.fingerprintOK !== false,
        id,
      )
    }
    const mock = await runBlind(site.origin, 'v3', true)
    assert.equal(mock.source, 'fixture')
    assert.ok(mock.urlOK)
    console.log('隔离环境策略与内置回归', scenarios.length, '项，未通过项', failed)
  } finally {
    site.close()
  }
}
