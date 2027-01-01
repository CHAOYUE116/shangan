// 从 Android 实际资源加载。新浏览器上下文、只读 SQLite、本地模拟插件，禁止外连。
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {browserOptions} from './with-server.mjs';
import path from 'node:path';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const android=fileURLToPath(new URL('../../../app-shangan/android/app/src/main/assets/',import.meta.url));
export async function withApp(test,{assets=android,root=path.join(assets,'public'),fresh=false}={}) {
const version=fs.readFileSync(path.join(assets,'db-version.txt'),'utf8').trim().split(/\s+/)[0];
const db=new DatabaseSync(path.join(assets,'tiku_app.db'),{readOnly:true});
const imgs=new DatabaseSync(path.join(assets,'images.db'),{readOnly:true});
for (const d of [db,imgs])d.exec('PRAGMA query_only=ON;PRAGMA temp_store=memory;');

const counts={},sqlerrors=[],errors=[];
const browser=await chromium.launch(browserOptions());
let context;
try {
context=await browser.newContext({viewport:{width:390,height:840},locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
const page=await context.newPage();
page.setDefaultTimeout(12000);
page.on('pageerror',e=>errors.push(e.message.slice(0,170)));
page.on('dialog',async d=>await d.accept());
const origin='https://localhost';
await context.route('**/*',async route=>{
 const req=route.request(),u=new URL(req.url());
 if(u.origin!==origin)return route.abort('blockedbyclient');
 if(u.pathname==='/__mock_read_sql'){
  const [method,s,args]=JSON.parse(req.postData());
  try{
   if(!['get','all'].includes(method)||!/^\s*(select|with|pragma)\b/i.test(s))throw Error('only reads');
   const d=/FROM images\b/i.test(s)?imgs:db;
   counts[method]=(counts[method]||0)+1;
   const result=d.prepare(s)[method](...JSON.parse(args).map(x=>x==null?null:String(x)));
   const body=JSON.stringify(result??null,(_k,v)=>v instanceof Uint8Array?{__b64:Buffer.from(v).toString('base64')}:v);
   return route.fulfill({body,contentType:'application/json'});
  }catch(e){sqlerrors.push(e.message.slice(0,120));return route.fulfill({body:JSON.stringify({__error:e.message})})}
 }
 const file=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':decodeURIComponent(u.pathname)));
 if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404,body:''});
 return route.fulfill({path:file});
});
await context.addInitScript(({version,fresh})=>{
 const query=(meth,sql,args)=>{const xhr=new XMLHttpRequest();xhr.open('POST','/__mock_read_sql',false);xhr.send(JSON.stringify([meth,sql,args]));return xhr.responseText};
 window.NativeDB={open:()=>'ok',flavor:()=>'prod',getDbVersion:()=>version,get:(s,a)=>query('get',s,a),all:(s,a)=>query('all',s,a)};
 window.__files={};
 window.Capacitor={isNativePlatform:()=>true,Plugins:{Filesystem:{
   mkdir:async()=>{},writeFile:async({path,data})=>{window.__files[path]=data},
   readFile:async({path})=>{if(!window.__files[path])throw Error('missing');return {data:window.__files[path]}},
   getUri:async()=>({uri:''}),readdir:async()=>({files:[]}),deleteFile:async()=>{}
 }}};
 if (fresh) return;
 // 模拟正常重启，不覆盖上一次实际保存的备考档案。
 if (localStorage.getItem('sg_profile') === null) localStorage.setItem('sg_profile',JSON.stringify({examType:'公务员',province:'山东',examName:'国考',examDate:'2027-11-28',dailyGoal:20,scheme:'公务员·国考',excluded:[]}));
 localStorage.setItem('sg_ai_onboard','skip');localStorage.setItem('sg_skills_seeded','1');localStorage.setItem('sg_settings_v1',JSON.stringify({autoNext:false}));
},{version,fresh});
const boot=async()=>{await page.goto(origin+'/');await page.waitForFunction(()=>window.__BOOT__?.some(x=>x[0]==='home-rendered'));await page.evaluate(async()=>{await window.__LOCAL_API_PROMISE__;});};
 await boot();

 await test({page,boot,db,imgs,errors,sqlerrors,counts,context});
 assert.deepEqual(errors, [], '页面异常');
 assert.deepEqual(sqlerrors, [], 'SQL 异常');
}finally{
 try {
   await context?.close();
 } finally {
   db.close(); imgs.close();
   await browser.close();
 }
}
}
