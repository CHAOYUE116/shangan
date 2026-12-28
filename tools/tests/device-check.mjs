// 只接收隔离测试模拟器转发到本机的调试页面。
import { chromium } from 'playwright-core';
import {fileURLToPath} from 'node:url';
import {sourceVersion} from '../lib/project-version.mjs';
import assert from 'node:assert/strict';
const [port,mode,flavor]=process.argv.slice(2);
assert.match(port,/^\d+$/);
const browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:15000,noDefaults:true});
try {
 const page=browser.contexts()[0].pages()[0];
 assert.ok(page);
 assert.equal(new URL(page.url()).origin,'https://localhost');
 await page.waitForFunction(()=>window.__BOOT__?.some(b=>b[0]==='home-rendered'),null,{timeout:60000});
 console.log('Android test',new URL(page.url()).origin);
 const result=await page.evaluate(()=>({
   title:document.title,
   boot:window.__BOOT__?.map(x=>String(x[0]).slice(0,52)),
   view:document.querySelector('#view')?.textContent.length,
   onboarding:document.querySelector('#onboard')?.hidden,
   api:!!window.__LOCAL_API_PROMISE__,
   db:window.NativeDB?.getDbVersion(),flavor:window.NativeDB?.flavor(),
   app:window.AppUpdate?JSON.parse(window.AppUpdate.status()).currentVersionCode:null,
   hint:document.querySelector('#toast')?.textContent.slice(0,120),
 }));
 console.log(result);
 assert.equal(result.flavor,flavor);
 assert.equal(result.app,sourceVersion(fileURLToPath(new URL('../../',import.meta.url))).versionCode);
 assert.ok(result.boot?.includes('home-rendered'));
 if(mode==='safety'){
   const state=await page.evaluate(()=>{
     const media=window.NativeMedia;
     const result=[typeof media.review,typeof media.audit,typeof media.clean];
     openMediaAudit();
     return result;
   });
   assert.deepEqual(state,['function','undefined','undefined']);
   console.log('✓ 相册检查只开放原生预览入口');
 }
 if(mode==='review'){
   const test=await page.evaluate(async()=>{
     const B=await import('/backup.js');
     if(localStorage.getItem('check_fixture')!=='isolated-20261228')throw Error('只允许隔离样本');
     const row=await B.maybeAutoBackup(window.__LOCAL_STORE__,{force:true});
     const name=row.name.split('/').pop();
     const copy=await B.readAutoBackup(name);
     await B.validatePayload(copy);
     const actual=await B.listAutoBackups();
     const content=await (await fetch('./app-assets/politics.json')).json();
     return {records:copy.data.records.length,favorites:copy.data.favorites.length,essays:copy.data.essays.length,
       native:!!window.Capacitor?.Plugins?.CapacitorHttp?.request,listed:actual.includes(name),
       articles:content.items.length,quizzes:content.items.reduce((a,q)=>a+(q.practice?.length||0),0)};
   });
   console.log(test);
   assert.equal(test.records,1);assert.equal(test.essays,1);assert.equal(test.favorites,1);
   assert.ok(test.native && test.listed && test.articles>=17 && test.quizzes>=51);
 }
 if(mode==='chapters') {
   const checks=await page.evaluate(async()=>{
     const results=[];
     const list=await api('/api/subjects');
     for(const sub of list) {
       const query='?subject='+encodeURIComponent(sub.subjectName);
       const groups=await api('/api/chapters'+query+'&year=all');
       const recent=await api('/api/chapters'+query+'&year=10&mock=0');
       const g=recent.find(g=>g.total>=15);
       const samples=await api('/api/practice'+query+'&year=10&mock=0&n=15&group='+encodeURIComponent(g.group));
       const total=items=>items.reduce((n,g)=>n+g.total,0);
       results.push([sub.subjectName,sub.questions,total(groups),total(recent),samples.length,
         samples.every(q=>q.subject===sub.subjectName && !q.blocked)]);
     }
     return results;
   });
   console.log('设备模块核对',checks);
   assert.equal(checks.length,5);
   for(const [,available,total,recent,n,valid] of checks) {
     assert.equal(total,available);
     assert(recent>0 && recent<=total && n>0 && valid);
   }
 }
 if(mode==='health') {
   const record=await page.evaluate(async()=>{
      try {
        const row=window.__LOCAL_IMAGES__.formula('h1d39bd24aabb95ca225b2bf');
        const blob=new Blob([row.blob],{type:row.mime});
        const image=await createImageBitmap(blob);
        const result={bytes:blob.size,width:image.width,height:image.height};
        image.close();return result;
      }catch(e){return {error:e.message.slice(0,160)};}
   });
   console.log('大图',record);
   assert.equal(record.bytes,3193397);assert.ok(record.width>0&&record.height>0);
 }
 if (mode==='first'||mode==='complete') {
   const view=await page.evaluate(async()=>{
     const q=await api('/api/question?id=2056968&paperId=84414');
     const other=await api('/api/question?id=2056968&paperId=77578');
     const checks=await api('/api/check/batch',{method:'POST',body:JSON.stringify({answers:[q,other].map(r=>({questionId:r.id,paperId:r.paperId,selected:[3]}))})});
     const stats=[];
     for (const id of [4451,2390701,5692309,19070493]) {
       const item=await api('/api/question?id='+id);
       startPractice([item],'设备离线图片验证',item.subject);
       const body=document.querySelector('#p-body');
       const analysis=document.createElement('div');
       analysis.innerHTML=renderRichText(item.analysisHtml||item.analysis||'');
       body.appendChild(analysis);
       const pictures=[...body.querySelectorAll('img')];
       const loaded=await Promise.all(pictures.map(img=>img.decode().then(()=>img.naturalWidth>0,()=>false)));
       stats.push({id,n:loaded.length,ok:loaded.filter(Boolean).length,miss:body.querySelectorAll('.img-placeholder').length});
       S.practice.open=false;clearInterval(S.practice.timer);clearSession();document.querySelector('#practice').hidden=true;
     }
     return {ids:[q.paperId,other.paperId],checks:checks.map(x=>x.ok),stats};
   });
   console.log(view);
   assert.deepEqual(view.ids.map(Number),[84414,77578]);
   assert.deepEqual(view.checks,[true,false]);
   assert.ok(view.stats.every(x=>x.n===x.ok&&x.miss===0));
   assert.ok(view.stats[1].ok>=4 && view.stats[2].ok>=4);
 }
 if(mode==='seed'||mode==='read'||mode==='complete'){
   const data=await page.evaluate(async mode=>{
     const store=window.__LOCAL_STORE__;
     const post=(path,body)=>api('/api/'+path,{method:'POST',body:JSON.stringify(body)});
     if(mode==='seed'){
       if (!localStorage.getItem('check_fixture')) {
         if ((await store.getAll('records')).length || (await store.getAll('favorites')).length)
             throw Error('仅限全新测试设备');
         localStorage.setItem('check_fixture','isolated-20261228');
       }
       if (S.ob) document.querySelector('[data-ob-skip]')?.click();
       const info={questionId:2056968,selected:[3],correct:true,paperId:84414,subject:'事业编·职测',attemptId:'upgrade-fixture'};
       await post('records',info);await post('records',info);
       if(!(await store.getAll('favorites')).length) await post('favorites',info);
       if(!(await store.getAll('essays')).length) await post('essays',{questionId:19301938,paperId:9100011,content:'仅用于设备回归的批改',answer:'验证覆盖升级',score:'10/15',fullScore:15});
     }
     const records=await store.getAll('records'),fav=await store.getAll('favorites'),essays=await store.getAll('essays');
     const B=await import('/backup.js');
     const payload=await B.buildPayload(store);
     await B.validatePayload(payload);
     return {marker:localStorage.getItem('check_fixture'),records:records.length,favorite:fav.length,essays:essays.length,
       id:records[0]?.question_id,attempt:records[0]?.attempt_id,essay:essays[0]?.answer,backup:true};
   },mode);
   console.log(data);
   assert.deepEqual(data,{marker:'isolated-20261228',records:1,favorite:1,essays:1,id:2056968,attempt:'upgrade-fixture',essay:'验证覆盖升级',backup:true});
 }
 if(mode==='backresult'){
   console.log(await page.evaluate(()=>({state:S.tab, view:S.lib.view, preview:!!$('#img-view.on'),sheet:!$('#sheet').hidden, practice:S.practice.open,back:typeof window.__handleBack, ob:!$('#onboard').hidden,focused:document.activeElement.id,visibility:document.visibilityState,session:loadSession()?.ids})));
 }
 if(mode==='backcheck'){
   const {execFileSync}=await import('node:child_process');
   const adb=(...args)=>execFileSync('D:/dev/android/platform-tools/adb.exe',['-P','5049','-s','emulator-5586',...args],{encoding:'utf8',timeout:10000});
   assert.equal(adb('emu','avd','name').split(/\s/)[0],'UpCheck34');
   assert.equal(await page.evaluate(()=>localStorage.getItem('check_fixture')),'isolated-20261228');
   await page.evaluate(async()=>{
     saveProfile(DEFAULT_PROFILE);
     $('#onboard').hidden=true;S.ob=null;S.aiOb=null;S.from=null;
     go('home');openSearch();
     const q=await api('/api/question?id=37303&paperId=397');
     startPractice([q],'返回键检查',q.subject);
     sheet('<div id="back-test">检查弹层</div>');
     openImageView('data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=');
   });
   const back=async(cond,name)=>{
     adb('shell','input','keyevent','4');
     await page.waitForFunction(cond,null,{timeout:4000});
     console.log('✓',name);
   };
   await back(()=>!document.querySelector('#img-view.on') && !document.querySelector('#sheet').hidden && S.practice.open,'先关闭预览');
   await back(()=>document.querySelector('#sheet').hidden && S.practice.open,'再关闭弹层');
   await back(()=>!S.practice.open && loadSession()?.ids?.[0]===37303 && S.lib.view==='search','练习保存，回到原页面');
   await back(()=>S.lib.view==='subjects' && S.tab==='library','从搜索回到题库');
   await back(()=>S.tab==='home','题库返回首页');
   adb('shell','input','keyevent','4');
   // 两个变体可以同时安装。按完整包名核对前台活动，避免实验版也匹配正式版前缀。
   const expected=flavor==='lab'?'com.kaogong.shangan.lab':'com.kaogong.shangan';
   let resumed='';
   for(let i=0;i<20;i++){
     await new Promise(resolve=>setTimeout(resolve,200));
     const line=adb('shell','dumpsys','activity','activities').split('\n').find(s=>/mResumedActivity|topResumedActivity/.test(s));
     resumed=line?.match(/\s([\w.]+)\/[\w.]+/)?.[1]||'';
     if(resumed && resumed!==expected)break;
   }
   assert.ok(resumed && resumed!==expected,'当前前台应用 '+resumed);
   console.log('前台切换',expected,'→',resumed);
   console.log('✓ 首页返回后台');
 }
 console.log('PASS',mode,flavor);
}finally{await browser.close()}
