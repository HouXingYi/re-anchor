import {createServer,Server} from 'node:http'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
const keys=['CB-201','CH-065','PO-110']
const cases=[
  ['baseline','逐行匹配','排除收货信息中的同名按钮',keys],
  ['reorder','行序改变','旧行号不能用作身份',keys],
  ['growth','新增商品','第四行应自动纳入结果',[...keys,'AD-008']],
  ['drift','样式改名','原选择器失效，核验本地恢复',keys],
  ['collision','同数错配','地址区混入，末行按钮类名更改',keys],
  ['redesign','结构改版','保留失败证据，等待修复',keys],
  ['duplicate','行内歧义','首行两个同名操作，禁止任意选择',keys],
  ['deleted','指定商品消失','对照单项的原目标，禁止替选',[]],
  ['empty','显式空态','列表为空且有空态证据',[]],
  ['async','延迟渲染','列表挂载后再核对',keys],
  ['shadow','开放组件','双层 Open Shadow DOM',keys],
  ['load','千行列表','批量比对固定业务键',Array.from({length:1000},(_,i)=>'SKU-'+i)]
] as const
export const scenarios=cases.map(([id,name,description,expected])=>({id,name,description,expected:[...expected],group:'履约订单'}))
export function baseline(origin:string,id:string){
  const single=id==='deleted'
  return {schemaVersion:1,enginePolicy:'dom-v1',intent:single?'只选 CB-201':'每行商品一个编辑按钮，排除地址',
    scope:{origin,pathPrefix:'/',roots:id==='shadow'?[{kind:'openShadow',host:{css:'#goods'}},{kind:'openShadow',host:{css:'.inner'}}]:[]},
    region:{css:"[data-package='package-1']",cardinality:'one'},units:{css:'[data-item]',unitKey:'data-item'},
    ...(single?{identity:{kind:'unitKeyEquals',key:'data-item',expected:'CB-201'}}:{}),
    target:{cardinality:single?'one':'onePerUnit',css:['.item-edit'],must:[{kind:'role',equals:'button'}],exclude:[{kind:'ancestor',css:'.address-card'}],
      signals:[{kind:'name',equals:'编辑',weight:4},{kind:'attribute',name:'data-op',equals:'edit-item',weight:3},{kind:'ancestor',css:'.product-row',weight:3}]},
    verify:{ready:'regionVisible',emptyCss:'.empty',coverage:single?'specifiedUnit':'eachUnit',empty:single?'reject':'requireEvidence'}}
}

const style=`*{box-sizing:border-box}body{margin:0;background:#f6f8fb;color:#222e43;font:14px "Microsoft Yahei",sans-serif}
header,main{padding:18px 5%}header,nav,.row,article{display:flex;align-items:center;gap:15px}
header{background:#152d48;color:#fff}header strong{font-size:18px;margin-right:auto}em{font-style:normal;color:#a8c9ec;margin-left:5px}
header span{font-size:12px;color:#c6d7ec}main{max-width:1120px;margin:auto}nav{margin:14px 0}
button,select{font:inherit;cursor:pointer;border-radius:5px;padding:6px 12px;border:1px solid #cfdbe6;color:#2169ba;background:white}
button:hover{background:#eff7ff}button.active{background:#2169ba;color:white}section,aside{background:white;border:1px solid #dfe5ee;border-radius:10px;overflow:hidden}
aside{padding:0 16px 16px;margin:16px 0}aside>button{margin:12px 8px 14px 0}
.row,article{justify-content:space-between;padding:14px;border-bottom:1px solid #edf1f6;flex-wrap:wrap}
.row b{font-size:13px}.heading{background:#edf2f9;color:#627088}.row div,.row span{display:flex;gap:6px}
footer{text-align:right;padding-top:10px}footer button{margin-left:5px}h1{font-size:21px}article div{flex:1}small{color:#677b95;display:block;margin-top:4px}
.icon{padding:9px;background:#edf4fc;color:#395478;border-radius:7px}output:not(:empty){position:fixed;bottom:15px;left:5%;background:#214365;color:white;padding:12px 20px;border-radius:8px}`

export async function startFixtures(port=4173){
  const servers:Server[]=[]
  const asset=(name:string)=>readFileSync(join(__dirname,name+'.js'))
  const scripts=new Map([['/fixture.js',asset('fixture')],['/runner.js',asset('runner')]])
  const origins:string[]=[]
  const close=()=>{for(const s of servers){s.closeAllConnections();s.close()}}
  try {
    for(let layer=0;layer<3;layer++){
      const s=createServer((req,res)=>{
        const url=new URL(req.url||'/', 'http://127.0.0.1')
        const js=scripts.get(url.pathname)
        if(js) return res.writeHead(200,{'content-type':'application/javascript;charset=utf-8'}).end(js)
        if(!['/','/empty','/frame','/handshake'].includes(url.pathname))return res.writeHead(404).end()
        const html = url.pathname==='/handshake'?'':url.pathname==='/empty'?'<script src="/runner.js"></script>':
          url.pathname==='/frame' && layer<2 ? `<iframe title="子页面" id="level${layer}" width="99%" height="980" src="${origins[layer+1]}/frame?ready=1&shadow=1"></iframe>`:
          '<script defer src="/fixture.js"></script>'+(url.searchParams.has('test')?'<script defer src="/runner.js"></script>':'')
        res.writeHead(200,{'content-type':'text/html;charset=utf-8','cache-control':'no-store',
          'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; frame-src http://127.0.0.1:*; form-action 'none'; base-uri 'none'"})
        res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>北岸履约中心</title><style>${style}</style><body>${html}</body></html>`)
      })
      servers.push(s)
      await new Promise<void>((ok,fail)=>{s.once('error',fail);s.listen(layer?0:port,'127.0.0.1',ok)})
      origins.push('http://127.0.0.1:'+(s.address() as {port:number}).port)
    }
    return {origin:origins[0],origins,close}
  }catch(error){close();throw error}
}

if(require.main===module) startFixtures(Number(process.env.PORT??4173)).then(({origin})=>console.log('履约测试站点 '+origin))
