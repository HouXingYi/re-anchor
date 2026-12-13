import {randomUUID} from 'node:crypto'
import type { Page } from './browser'
import {api, Emit, id, Input, sleep, Space, until} from './common'

type RunContext = {
  data:Input; paused:boolean; cancelled:boolean; step:number; pending:boolean; ended:boolean
}
const failure=(e:unknown)=> e instanceof Error ? e.message : String(e)
export function observe(result:Input) {
  const {decision,source,missingUnits,verification,conflicts,reasonCode,count,rawCount,documentEpoch,sdkVersion}=result
  return {decision,source,missingUnits,verification,conflicts,reasonCode,count,rawCount,documentEpoch,sdkVersion,
    rawDiff:{count:rawCount},finalDiff:{count,missingUnits}}
}
export class Replay {
  private clientInstanceId=randomUUID()
  private workspaceEpoch=1
  private active?:RunContext
  private claiming=false
  private polling=false
  space:Space='browse'
  constructor(private open:(env:string)=>Promise<Page>,private emit:Emit,private request=api){}
  get busy(){return this.claiming||!!this.active}
  private get control(){return {clientInstanceId:this.clientInstanceId,workspaceEpoch:this.workspaceEpoch}}
  private heartbeat(){
    return this.request('/control/session','PUT',{...this.control,workspace:this.space==='testing'?'cases':this.space})
  }
  set(space:Space){
    if(this.busy&&space!==this.space)throw Error('请先停止当前回放')
    if(this.space!==space){this.space=space;this.workspaceEpoch++}
  }
  async poll(){
    if(this.polling||this.claiming)return
    this.polling=true
    const revision=this.workspaceEpoch
    try{
      const state=await this.heartbeat()
      if(!this.busy&&!state.activeRun&&this.space==='replay'){
        const queue:Input[]=await this.request('/pending-runs')
        const item=queue.find(p=>p.grantId&&!p.blockedReason)
        if(item&&this.workspaceEpoch===revision&&!this.busy)
          await this.start({taskId:item.taskId,trigger:'schedule',expectedRev:item.revision,grantId:item.grantId})
      }
    }finally{this.polling=false}
  }
  async start(input:Input){
    if(this.space!=='replay'||this.busy)throw Error('请先进入空闲的回放工作区')
    this.claiming=true
    try {
      const taskId=id(input.taskId)
      await this.heartbeat()
      if(input.repairId&&input.confirmed!==true)throw Error('请确认复验路径')
      const data= input.repairId?
        await this.request('/repairs/'+id(input.repairId)+'/validations','POST',{...this.control,confirmed:true}):
        await this.request('/runs','POST',{...this.control,taskId,trigger:input.trigger||'manual',
          expectedRev:input.expectedRev,grantId:id(input.grantId)})
      id(data.runId)
      const run:RunContext={data,step:0,paused:false,cancelled:false,pending:false,ended:false}
      this.active=run
      this.progress(run,'RUNNING','正在打开起始页')
      void this.execute(run)
      return {runId:data.runId}
    } finally{this.claiming=false}
  }
  private progress(run:RunContext,status:string,message:string,extras:Input={}){
    const {runId,taskId,trigger,revision,total,envId}=run.data
    this.emit('replay.progress',{runId,taskId,trigger,revision,total,envId,stepNo:run.step,status,message,...extras})
  }
  private transition(run:RunContext,status:string,extras:Input={}){
    return this.request('/runs/'+id(run.data.runId)+'/transitions','POST',{...this.control,stepNo:run.step,status,...extras})
  }
  async command(method:string,p:Input){
    if(this.space!=='replay')throw Error('请切换至回放区')
    if(method==='replay.start')return this.start(p)
    if(method==='replay.review'&&p.confirmed===true&&!this.busy){
      await this.heartbeat()
      return this.request('/runs/'+id(p.runId)+'/transitions','POST',{...this.control,status:'REVIEWED',confirmed:true})
    }
    const run=this.active
    if(!run||run.ended||p.runId&&p.runId!==run.data.runId)throw Error('当前运行已结束')
    if(method==='replay.stop'){run.cancelled=true;return}
    if(method==='replay.pause'&&!run.paused){
      run.paused=true
      try{await this.transition(run,'PAUSED')}catch(e){run.paused=false;throw e}
      if(!run.ended)this.progress(run,'PAUSED','已暂停，尚未核实的动作不会重发')
    }else if(method==='replay.resume'&&run.paused){
      await this.transition(run,'RUNNING')
      run.paused=false
      if(!run.ended)this.progress(run,'RUNNING','继续回放')
    }else throw Error('当前状态无法执行该操作')
  }
  private async checkpoint(run:RunContext){
    while(run.paused&&!run.cancelled)await sleep(75)
    if(run.cancelled||this.active!==run||this.space!=='replay')throw Error('CANCELLED')
  }
  private async execute(run:RunContext){
    const data=run.data
    let outcome:Input={status:'FAILED',reasonCode:'PAGE_UNAVAILABLE'}
    const event=(name:string,evidence?:Input)=>this.request('/runs/'+data.runId+'/steps/'+run.step+'/events','POST',
      {...this.control,event:name,evidence})
    try{
      const page=await this.open(id(data.envId))
      await this.checkpoint(run)
      await page.navigate(data.startUrl)
      for(const [i,step] of data.steps.entries()){
        run.step=i+1
        await this.checkpoint(run)
        this.progress(run,'RUNNING',step.intent)
        outcome={status:'FAILED',reasonCode:'STEP_NOT_FOUND'}
        const found=await until(async()=>{
          await this.checkpoint(run)
          const r=await page.command('replay.locate',{locator:step.locator})
          return r.decision==='waiting'?undefined:r
        })
        if(found.decision!=='matched'||found.count!==1||!found.token){
          outcome={status:'FAILED',reasonCode:found.reasonCode||'STEP_NOT_FOUND',observation:observe(found)}
          throw Error('前置步骤无法唯一定位')
        }
        await this.checkpoint(run)
        const started=Date.now()
        if(!(await event('DISPATCH_INTENT',observe(found))).dispatchAllowed)throw Error('步骤未获授权')
        run.pending=true
        await this.checkpoint(run)
        // The only side-effecting command in this loop. Never retry on a lost acknowledgement.
        const sent=await page.command('replay.perform',{token:found.token,action:step.action,value:step.value})
        if(!sent?.performed)throw Error('动作未确认')
        await event('SENT')
        if(!step.after?.length)throw Error('缺少动作后置条件')
        for(const assertion of step.after){
          await until(async()=>{
            const check=await page.command('replay.check',{assertion}).catch(()=>undefined)
            if(check?.reason==='AUTH_EXPIRED')throw Error('登录已失效，请人工复核上一步结果')
            return check?.passed||undefined
          },7000,'动作后置条件未满足')
        }
        await event('VERIFIED',{checks:step.after.length,durationMs:Date.now()-started})
        run.pending=false
      }
      await this.checkpoint(run)
      outcome={status:'FAILED',reasonCode:'ROOT_UNAVAILABLE'}
      const result=await until(async()=>{
        const r=await page.command('matcher.preview',{fingerprint:data.fingerprint})
        return r.decision==='waiting'?undefined:r
      })
      await this.checkpoint(run)
      const success=result.decision==='matched'||result.decision==='empty'
      outcome={status:success?'SUCCEEDED':'FAILED',targetChecked:true,hitCount:result.count,
        decision:result.decision,observation:observe(result),reasonCode:success?undefined:result.reasonCode||'TARGET_MISMATCH',
        message:success?'已核验目标':'目标需要核对'}
    } catch(e) {
      if(run.pending)outcome={status:'OUTCOME_UNKNOWN',reasonCode:'UNVERIFIED_ACTION'}
      else if(run.cancelled)outcome={status:'CANCELLED'}
      outcome.message=failure(e)
    }
    run.ended=true
    try{
      const final=await this.transition(run,outcome.status,outcome)
      this.progress(run,final.status,final.message||outcome.message,{...outcome,status:final.status})
    }catch(e){
      this.progress(run,run.pending?'OUTCOME_UNKNOWN':'INTERRUPTED','运行中断，请复核记录。'+failure(e))
    }finally{this.active=undefined}
  }
}
