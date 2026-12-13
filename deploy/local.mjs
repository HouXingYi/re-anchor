// Bring up the local H2 profile and an isolated Python process for the life of the desktop.
import {createRequire} from 'node:module'
import {spawn} from 'node:child_process'
import {mkdirSync,mkdtempSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
const root=fileURLToPath(new URL('../',import.meta.url))
const folder=join(root,'re-anchor-desktop')
const electron=createRequire(join(folder,'package.json'))('electron')
const agent=join(root,'re-anchor-agent')
const python=join(agent,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python')
const checkPackage=process.argv.includes('--check-package')
const testing=checkPackage||process.argv.includes('--check')
const local=testing?mkdtempSync(join(tmpdir(),'ra-verify-')):join(root,'.local','app')
mkdirSync(local,{recursive:true})
const children=new Set()
function launch(cmd,args,cwd,env={}){
  const child=spawn(cmd,args,{cwd,stdio:'inherit',windowsHide:true,env:{...process.env,...env}})
  children.add(child)
  child.on('exit',()=>children.delete(child))
  child.on('error',e=>{console.error(e.message);child.failed=true})
  return child
}
function shutdown(){
  for(const child of children)if(child.exitCode===null)child.kill()
}
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,shutdown)
process.on('exit',shutdown)
async function available(port){
  const socket=createServer()
  return new Promise((resolve,reject)=>{
    socket.on('error',()=>reject(Error('端口 '+port+' 已占用，请关闭开发服务或使用 pnpm start 连接已启动的业务服务。')))
    socket.listen(port,'127.0.0.1',()=>{const n=socket.address().port;socket.close(()=>resolve(n))})
  })
}
async function ready(child,port){
  for(let attempt=0;attempt<160;attempt++){
    if(child.exitCode!==null||child.failed)throw Error('服务启动失败，请检查以上日志')
    const r=await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1200)}).catch(()=>null)
    if(r?.ok)return
    await sleep(300)
  }
  throw Error('健康检查超时 '+port)
}
try{
  const serverPort=await available(testing?0:18080)
  const agentPort=await available(testing?0:18001)
  const ai=launch(python,['-m','uvicorn','app.main:app','--host','127.0.0.1','--port',String(agentPort),'--no-access-log'],
    agent,{RA_MODEL_MODE:testing?'fixture':process.env.RA_MODEL_MODE||'fixture'})
  const business=launch('java',['-jar',join(root,'re-anchor-server/target/re-anchor-server.jar'),
    '--spring.profiles.active=local','--server.address=127.0.0.1','--server.port='+serverPort,
    '--spring.datasource.url=jdbc:h2:file:./data/local;MODE=MySQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_ON_EXIT=FALSE',
    '--spring.datasource.username=sa','--spring.datasource.password=',
    '--reanchor.agent-url=http://127.0.0.1:'+agentPort,'--reanchor.snapshot-dir=./data/snapshots'],local)
  await Promise.all([ready(ai,agentPort),ready(business,serverPort)])
  console.log('本地服务已就绪。数据目录',local)
  const flags=checkPackage?[[join(root,'re-anchor-testing','test','packaged.cjs')]]:
    testing?[['--ra-smoke','--ra-integration'],['--ra-smoke','--ra-ui']]:[[]]
  for(const args of flags){
    const ui=launch(checkPackage?process.execPath:electron,checkPackage?args:['.',...args],folder,
      {RA_API_PORT:String(serverPort),RA_ALLOW_TEST_DATA:testing?'1':'0'})
    await new Promise((resolve,reject)=>{
      ui.once('error',reject)
      ui.once('exit',code=>code===0?resolve():reject(Error('Electron 退出码 '+code)))
    })
  }
} finally {shutdown()}
