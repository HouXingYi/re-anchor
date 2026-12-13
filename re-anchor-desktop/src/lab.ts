import { WebContentsView } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Input } from './common'
type Scenario = {id:string;name:string;description:string;expected:string[];group:string}
type Site = {origin:string;origins:string[];close:()=>void}
const fixtures = require('@re-anchor/testing') as {
  scenarios: Scenario[]
  baseline:(origin:string, id:string)=>Input
  startFixtures:(port?:number)=>Promise<Site>
}
export const {scenarios,baseline,startFixtures} = fixtures
export function difference(a:string[], b:string[]) {
  const tally = new Map<string,number>()
  for (const str of b) tally.set(str,(tally.get(str)||0)+1)
  return a.filter(str => {
    const n = tally.get(str)||0
    if (!n) return true
    tally.set(str,n-1)
    return false
  })
}
export function caseUrl(origin:string, key:string, run=false) {
  if (!scenarios.some(item=>item.id===key)) throw Error('未找到内置场景')
  return origin+'/?case='+key+'&ready=1'+(run?'&test=1':'')
}
export async function runCases(origin:string, input: Input) {
  const batch = Array.isArray(input.caseIds)
  const keys = batch ? input.caseIds : [input.snapshot?'snapshot':input.fixture||input.id||'baseline']
  if (keys.length > 100) throw Error('每批最多 100 个场景')
  const view = new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:'case-'+randomUUID()}})
  const wc=view.webContents
  wc.setWindowOpenHandler(()=>({action:'deny'}))
  wc.on('will-navigate', e=>e.preventDefault())
  try {
    const results=[]
    for (const key of keys) {
      const spec=scenarios.find(s=>s.id===key)
      const expected: string[]|undefined = input.expected || (input.snapshot ? undefined : spec?.expected)
      const url=input.snapshot?origin+'/empty':caseUrl(origin,key,true)
      await wc.loadURL(url)
      const args={fingerprint:input.fingerprint||baseline(origin,key),snapshot:input.snapshot,mode:input.mode}
      if(wc.getURL()!==url) throw Error('测试页面已失效')
      const result = await wc.executeJavaScript('window.runFixture('+JSON.stringify(args)+')')
      const raw = await wc.executeJavaScript('window.runFixture('+JSON.stringify({...args,mode:'css'})+')')
      const extra=difference(result.actual,expected||[])
      const missing=difference(expected||[],result.actual)
      const safeMissing=key==='deleted' && !input.snapshot && result.decision==='mismatch'
      const passed=!!expected && !extra.length && !missing.length && (safeMissing||['matched','empty'].includes(result.decision))
      results.push({...result,id:key,name:spec?.name||'现场快照',expected,extra,missing,passed,
        raw,stage:result.source,status:!expected?'UNVERIFIED':passed?'PASSED':'FAILED'})
    }
    return batch?results:results[0]
  } finally {wc.close()}
}
