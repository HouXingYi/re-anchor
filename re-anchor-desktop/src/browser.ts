import {BrowserWindow, ipcMain, session, WebContentsView} from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { address, Emit, id, Input, root, until } from './common'

type Route = {tab:number; frame:number; documentEpoch:string; url:string}
const sandbox={sandbox:true,nodeIntegration:false,contextIsolation:true,webSecurity:true}
const routeKey = (m:Route)=>m.tab+'/'+m.frame
export const partition = (env:string)=> session.fromPartition('persist:ra-'+id(env))
const log = (...values:unknown[]) => {if(process.argv.includes('--ra-smoke')) console.log(...values)}

export class BrowserProfile {
  private relay!:BrowserWindow
  private ready=false
  readonly routes=new Map<string,Route>()
  private pending=new Map<string,{route:Route;resolve:(data:Input)=>void;reject:(e:Error)=>void}>()
  private views=new Set<Page>()
  private session:Electron.Session
  constructor(readonly env:string){
    this.session=partition(env)
    this.session.setPermissionRequestHandler((_wc,_permission,cb)=>cb(false))
    this.session.setPermissionCheckHandler(()=>false)
  }
  async open(){
    const folder=join(root,'re-anchor-extension','dist')
    const loader=this.session.extensions
    const ext=loader.getAllExtensions().find(x=>x.path===folder) || await loader.loadExtension(folder)
    const relay=this.relay=new BrowserWindow({show:false,webPreferences:{...sandbox,
      session:this.session,preload:join(__dirname,'relay-preload.js'),backgroundThrottling:false}})
    relay.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    relay.webContents.on('will-navigate',e=>e.preventDefault())
    relay.webContents.on('console-message',({message})=>log('中继',message))
    const url='chrome-extension://'+ext.id+'/relay.html'
    const listener=(e:Electron.IpcMainEvent,m:any)=>{
      if(relay.isDestroyed() || e.sender!==relay.webContents || !e.senderFrame ||
        e.senderFrame!==relay.webContents.mainFrame || e.senderFrame.url!==url || !m)return
      this.receive(m)
    }
    ipcMain.on('relay:report',listener)
    relay.on('closed',()=>ipcMain.removeListener('relay:report',listener))
    await relay.loadURL(url)
    await until(()=>this.ready||undefined,5000,'内置扩展中继未就绪')
    return this
  }
  attach(page:Page){this.views.add(page)}
  detach(page:Page){this.views.delete(page)}
  private receive(m:Route & Input){
    if(m.kind==='ready'){this.ready=true;return}
    if(!Number.isInteger(m.tab)||!Number.isInteger(m.frame)||!m.documentEpoch)return
    const key=routeKey(m)
    if(m.kind==='hello'){
      this.routes.set(key,m)
      log('连接文档',key,m.url)
      for(const page of this.views) if(page.tab===m.tab) page.sync(m)
      return
    }
    if(this.routes.get(key)?.documentEpoch!==m.documentEpoch)return
    if(m.kind==='gone') this.routes.delete(key)
    if(m.kind==='event')for(const page of this.views)if(page.tab===m.tab)page.onEvent(m.type,m.payload)
    if(m.kind==='result'){
      const p=this.pending.get(m.requestId)
      if(!p||routeKey(p.route)!==key||p.route.documentEpoch!==m.documentEpoch)return
      m.ok?p.resolve(m.value):p.reject(Error(m.error||'扩展没有完成命令'))
    }
  }
  async send(route:Route,method:string,payload:Input={}):Promise<any>{
    if(this.routes.get(routeKey(route))?.documentEpoch!==route.documentEpoch)throw Error('文档已变更')
    const requestId=randomUUID()
    const {tab,frame,documentEpoch}=route
    let timer:NodeJS.Timeout|undefined
    try {
      return await new Promise<Input>((resolve,reject)=>{
        this.pending.set(requestId,{route,resolve,reject})
        timer=setTimeout(()=>reject(Error('扩展响应超时 '+method)),6500)
        this.relay.webContents.send('relay:command',{kind:'command',requestId,tab,frame,documentEpoch,method,payload})
      })
    } finally {clearTimeout(timer);this.pending.delete(requestId)}
  }
  close(){
    for(const page of this.views)page.close()
    for(const p of this.pending.values())p.reject(Error('浏览器环境已关闭'))
    if(this.relay&&!this.relay.isDestroyed())this.relay.destroy()
  }
}

export class Page {
  tab?:number
  readonly view:WebContentsView
  private recording=false
  private picking=false
  get wc(){return this.view.webContents}
  get main(){return this.profile.routes.get(this.tab+'/0')}
  constructor(readonly profile:BrowserProfile,readonly readonlyMode:boolean,private emit:Emit){
    profile.attach(this)
    this.view=new WebContentsView({webPreferences:{...sandbox,session:partition(profile.env),
      backgroundThrottling:false,disableDialogs:readonlyMode}})
    this.wc.setWindowOpenHandler(()=>({action:'deny'}))
    const check=(e:Electron.Event,url:string)=>{try{address(url)}catch{e.preventDefault()}}
    this.wc.on('will-navigate',check)
    this.wc.on('will-redirect',check)
    if(readonlyMode){
      this.wc.on('before-input-event',e=>e.preventDefault())
      this.wc.on('before-mouse-event',e=>e.preventDefault())
    }
    this.wc.on('will-prevent-unload',e=>e.preventDefault())
    this.wc.on('did-start-loading',()=>this.changed())
    this.wc.on('did-stop-loading',()=>this.changed())
    this.wc.on('page-title-updated',()=>this.changed())
    this.wc.on('did-navigate-in-page',()=>this.changed())
    this.wc.on('console-message',({message})=>log('网页',message))
  }
  changed(){
    if(this.wc.isDestroyed())return
    this.emit('view.changed',{url:this.wc.getURL(),title:this.wc.getTitle(),loading:this.wc.isLoadingMainFrame()})
  }
  async bind(origin:string){
    const handshake=origin+'/handshake?nonce='+randomUUID()
    await this.wc.loadURL(handshake)
    this.tab=await until(()=>[...this.profile.routes.values()].find(r=>r.url===handshake&&r.frame===0)?.tab,9000,'内置扩展未连接页面')
  }
  async navigate(url:string){
    const old=this.main?.documentEpoch
    const oldUrl=this.wc.getURL().split('#')[0]
    await this.wc.loadURL(address(url))
    await until(()=>this.main&&(this.main.documentEpoch!==old||oldUrl===url.split('#')[0])?this.main:undefined,9000,'当前页面无法连接扩展')
    this.changed()
  }
  sync(route:Route){
    void (async()=>{
      if(this.recording)await this.profile.send(route,'capture.start')
      if(this.picking)await this.profile.send(route,'capture.pick')
    })().catch(()=>{})
  }
  onEvent(type:string,payload:Input){
    if(type==='capture.picked'||type==='capture.cancelled'){
      if(!this.picking)return
      void this.command(type==='capture.picked'?'capture.stop':'capture.cancel').catch(()=>{})
    }
    if(type==='capture.step'&&!this.recording)return
    if(['capture.picked','capture.step','matcher.changed','matcher.stale','matcher.blocked','capture.warning','capture.error','capture.cancelled'].includes(type))
      this.emit(type,payload)
  }
  async command(method:string,payload:Input={}){
    if(!this.main)throw Error('页面尚未就绪')
    if(['capture.start','capture.stop','capture.pick','capture.cancel'].includes(method)){
      if(this.readonlyMode)throw Error('回放页面禁止采集')
      if(method==='capture.start')this.recording=true
      if(method==='capture.stop')this.picking=false
      if(method==='capture.pick')this.picking=true
      if(method==='capture.cancel')this.picking=false
      const frames=[...this.profile.routes.values()].filter(r=>r.tab===this.tab)
      // The content script flushes a pending post-action observation before
      // acknowledging stop. Keep accepting it until all frames have replied.
      try {
        return (await Promise.all(frames.map(r=>this.profile.send(r,method,payload))))[0]
      } finally {
        if(method==='capture.stop')this.recording=false
      }
    }
    return this.profile.send(this.main,method,payload)
  }
  close(){
    this.profile.detach(this)
    if(!this.wc.isDestroyed())this.wc.close()
  }
}
