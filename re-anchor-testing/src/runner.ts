import { matcher, createDOMAdapter } from '@re-anchor/matcher'
import type { FingerprintV1 } from '@re-anchor/matcher'

type Tree = {tag:string;attrs?:Record<string,string>;children?:Tree[];text?:string}
type Spec = {fingerprint:FingerprintV1; snapshot?:{tree:Tree;truncated?:boolean};mode?:'verify'|'css'}
let remaining=2000
function rebuild(row:Tree,depth=0):Element {
  if(--remaining < 0 || depth>64) throw Error('样本超过 2,000 节点或 64 层')
  const node=document.createElement(/^(section|div|main|a|span|b|button|input|form|label|tr|td|th|table|tbody|li|ul|p|article|aside|header|footer|nav|strong|small|em|i|h[1-6])$/.test(row.tag)?row.tag:'div')
  for(const [key,value] of Object.entries(row.attrs||{})){
    if(/^(id|name|type|role|class|title|disabled|hidden|aria-[a-z-]+|data-[a-z0-9-]+)$/.test(key))node.setAttribute(key,String(value))
  }
  if(row.text) node.textContent=row.text
  for(const child of row.children||[]) node.append(rebuild(child,depth+1))
  return node
}
async function evaluateCase({fingerprint,snapshot,mode}:Spec){
  const fp=structuredClone(fingerprint)
  if(snapshot){
    if(snapshot.truncated || !snapshot.tree || fp.scope.roots.length)throw Error('静态样本被截断或不包含跨根上下文')
    if(JSON.stringify(snapshot.tree).length > 524288)throw Error('样本体积超限')
    remaining=2000
    document.body.replaceChildren(rebuild(snapshot.tree))
    fp.scope.origin=location.origin
    fp.scope.pathPrefix='/'
  }
  const adapter=createDOMAdapter(document)
  const plan=matcher.compile(fp)
  const start=performance.now()
  let result=await matcher.query(plan,adapter,mode||'verify')
  while(result.decision==='waiting' && performance.now()-start<1400){
    await new Promise(r=>setTimeout(r,40))
    result=await matcher.query(plan,adapter,mode||'verify')
  }
  const actual=result.targets.map((ref,i)=>{
    const el=adapter.resolve(ref)
    if(!el) throw Error('文档已变化')
    return el.closest('[data-item]')?.getAttribute('data-item') || (el.closest('.address-card')?'address':null) ||
      el.getAttribute('data-key') || el.id || el.getAttribute('aria-label') || el.textContent?.trim() || 'node-'+(i+1)
  })
  return {actual,decision:result.decision,reason:result.reasonCode,source:result.source,durationMs:performance.now()-start,
    rawCount:result.verification?.rawCount,missingUnits:result.missingUnits}
}
Object.defineProperty(window,'runFixture',{value:evaluateCase})
