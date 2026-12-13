import { BrowserWindow, ipcMain, WebContentsView } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { api, exposedPath, id, Input, root, Space } from './common'
import { BrowserProfile, Page, partition } from './browser'
import { caseUrl, runCases, scenarios } from './lab'
import { Replay } from './replay'

export class Studio {
  private ui=join(root,'re-anchor-web','dist','index.html')
  private profiles=new Map<string,Promise<BrowserProfile>>()
  private pages:Partial<Record<'browse'|'replay',Page>>={}
  private lab?:WebContentsView
  private bounds={x:0,y:0,width:0,height:0,visible:false}
  private visible?:WebContentsView
  private timer?:NodeJS.Timeout
  private closing=false
  readonly win:BrowserWindow
  readonly replay:Replay
  constructor(readonly origin:string,hidden=false){
    this.win=new BrowserWindow({width:1480,height:960,minWidth:1024,minHeight:700,
      autoHideMenuBar:true,backgroundColor:'#f5f7fa',show:!hidden,title:'Re:Anchor',
      webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,
        preload:join(__dirname,'preload.js')}})
    const wc=this.win.webContents
    wc.setWindowOpenHandler(()=>({action:'deny'}))
    wc.on('will-navigate',e=>e.preventDefault())
    const handler=async(e:Electron.IpcMainInvokeEvent,method:string,p:Input)=>{
      if(this.closing||e.sender!==wc||!e.senderFrame||e.senderFrame!==wc.mainFrame||
          e.senderFrame.url.split('#')[0]!==pathToFileURL(this.ui).href)throw Error('无法确认工作台来源')
      return this.dispatch(method,p||{})
    }
    this.replay=new Replay(env=>this.open(env,'replay'),(type,payload)=>this.emit(type,payload))
    ipcMain.handle('studio:request',handler)
    this.win.on('closed',()=>{
      this.closing=true
      clearInterval(this.timer)
      ipcMain.removeHandler('studio:request')
      this.lab?.webContents.close()
      for(const profile of this.profiles.values())void profile.then(p=>p.close()).catch(()=>{})
    })
  }
  async start(){
    await this.win.loadFile(this.ui)
    this.timer=setInterval(()=>this.poll(),15000)
    this.poll()
  }
  private poll(){
    void this.replay.poll().catch(e=>this.emit('service.error',{message:e.message}))
  }
  private emit(type:string,payload:unknown){
    if(!this.closing&&!this.win.isDestroyed())this.win.webContents.send('studio:event',{type,payload})
  }
  private render(){
    const space=this.replay.space
    const view=space==='testing'?this.lab:this.pages[space]?.view
    if(this.visible&&this.visible!==view){
      this.win.contentView.removeChildView(this.visible)
      this.visible=undefined
    }
    if(!view||view.webContents.isDestroyed())return
    if(!this.visible){this.win.contentView.addChildView(view);this.visible=view}
    const {x,y,width,height,visible}=this.bounds
    const [w,h]=this.win.getContentSize()
    view.setVisible(visible&&x<w&&y<h)
    if(visible&&x<w&&y<h)view.setBounds({x,y,width:Math.min(width,w-x),height:Math.min(height,h-y)})
  }
  private async open(env:string,space:'browse'|'replay'){
    const old=this.pages[space]
    if(space==='browse'&&old?.profile.env===env)return old
    if(old){delete this.pages[space];this.render();old.close()}
    let pending=this.profiles.get(env)
    if(!pending){
      const profile=new BrowserProfile(env)
      pending=profile.open().catch(e=>{this.profiles.delete(env);profile.close();throw e})
      this.profiles.set(env,pending)
    }
    const page=new Page(await pending,space==='replay',(type,payload)=>{
      if(this.replay.space===space&&this.pages[space]===page)this.emit(type,payload)
    })
    try{await page.bind(this.origin)}catch(e){page.close();throw e}
    this.pages[space]=page
    this.render()
    return page
  }
  async dispatch(method:string,p:Input){
    const space=this.replay.space
    if(method==='api'){
      const verb=p.method||'GET'
      return api(exposedPath(p.path,verb),verb,p.body)
    }
    if(method==='workspace.set'){
      const next:Space=p.workspace
      if(!['browse','replay','testing'].includes(next))throw Error('工作区不存在')
      this.replay.set(next)
      if(next!==space)this.bounds.visible=false
      this.render()
      if(space==='replay'&&next!==space){
        this.pages.replay?.close()
        delete this.pages.replay
      }
      if(next!=='testing')this.pages[next]?.changed()
      if(next!==space)this.poll()
      return
    }
    if(method==='view.bounds'){
      const {x,y,width,height,visible}=p
      if(![x,y,width,height].every(v=>Number.isSafeInteger(v)&&v>=0&&v<50000))throw Error('页面范围无效')
      this.bounds={x,y,width,height,visible:!!visible&&width>0&&height>0}
      this.render()
      return
    }
    if(method==='environment.clear'){
      const env=id(p.envId)
      if(this.pages.browse?.profile.env===env||this.replay.busy)throw Error('请先切换环境并停止回放')
      if(this.pages.replay?.profile.env===env){
        const old=this.pages.replay
        delete this.pages.replay
        this.render()
        old.close()
      }
      const profile=await this.profiles.get(env)
      this.profiles.delete(env)
      profile?.close()
      const storage=partition(env)
      await storage.clearStorageData()
      await storage.clearCache()
      await storage.clearAuthCache()
      await storage.closeAllConnections()
      return
    }
    if(method.startsWith('replay.'))return this.replay.command(method,p)
    if(method==='testing.list')return scenarios
    if(space==='testing'){
      if(method==='testing.run')return runCases(this.origin,p)
      if(method==='testing.close'){
        const lab=this.lab
        this.lab=undefined
        this.render()
        lab?.webContents.close()
        return
      }
      if(method==='testing.open'){
        if(!this.lab){
          this.lab=new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:'lab'}})
          this.lab.webContents.setWindowOpenHandler(()=>({action:'deny'}))
          this.lab.webContents.on('will-navigate',e=>e.preventDefault())
        }
        this.render()
        return this.lab.webContents.loadURL(caseUrl(this.origin,p.fixture))
      }
      throw Error('测试区禁止操作业务页面')
    }
    if(space==='browse'&&method==='view.navigate'){
      const page=await this.open(id(p.envId),'browse')
      return page.navigate(p.url==='http://127.0.0.1:4173/'?this.origin+'/':p.url)
    }
    const page=this.pages[space]
    if(!page)throw Error('请先打开页面')
    if(space==='browse'){
      if(method==='view.back')return page.wc.navigationHistory.goBack()
      if(method==='view.forward')return page.wc.navigationHistory.goForward()
      if(method==='view.reload')return page.wc.reload()
      if(['capture.start','capture.stop','capture.pick','capture.cancel','capture.snapshot','matcher.block'].includes(method))
        return page.command(method,p)
    }
    if(method==='matcher.propose'&&space==='replay'&&!this.replay.busy){
      const proposals=await page.command(method,p)
      return {candidates:proposals.candidates.map((c:Input)=>({...c,
        fingerprint:{...p.fingerprint,target:{...p.fingerprint.target,
          css:c.fingerprint.target.css,signals:c.fingerprint.target.signals}}}))}
    }
    if(['matcher.preview','matcher.clear'].includes(method)&&!this.replay.busy)return page.command(method,p)
    throw Error('当前工作区没有开放该操作')
  }
}
