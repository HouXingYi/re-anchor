import {createRequire} from 'node:module'
import {cpSync, mkdirSync, copyFileSync, writeFileSync, existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname, join,basename} from 'node:path'
if(process.platform!=='win32')throw Error('请在目标 Windows 机器上构建便携版')
const root=fileURLToPath(new URL('../',import.meta.url))
const desktop=join(root,'re-anchor-desktop')
const require=createRequire(join(desktop,'package.json'))
const source=dirname(require('electron'))
const out=join(root,'out','ReAnchor-win-'+process.arch)
const app=join(out,'resources','app')
const host=join(app,'re-anchor-desktop','dist')
const lib=join(app,'node_modules','@re-anchor','testing')
mkdirSync(host,{recursive:true})
// Electron, Chromium licences and resources. Exclude Electron's development app.
cpSync(source,out,{recursive:true,filter:f=>!['default_app.asar','electron.exe'].includes(basename(f))})
copyFileSync(join(source,'electron.exe'),join(out,'ReAnchor.exe'))
for(const module of ['browser','common','lab','main','preload','relay-preload','replay','studio']){
  copyFileSync(join(desktop,'dist',module+'.js'),join(host,module+'.js'))
}
for(const dir of ['re-anchor-web','re-anchor-extension'])cpSync(join(root,dir,'dist'),join(app,dir,'dist'),{recursive:true})
cpSync(join(root,'re-anchor-testing','dist'),lib,{recursive:true})
writeFileSync(join(lib,'package.json'),JSON.stringify({name:'@re-anchor/testing',main:'index.cjs'}))
writeFileSync(join(app,'package.json'),JSON.stringify({
  name:'re-anchor',version:require('./package.json').version,productName:'ReAnchor',main:'re-anchor-desktop/dist/main.js'
}))
for(const file of ['smoke.js','integration.js','workbench-test.js'])if(existsSync(join(host,file)))throw Error('输出目录混入测试模块')
console.log('Windows 未签名便携开发版',join(out,'ReAnchor.exe'))
