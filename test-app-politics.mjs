import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';

await withApp(async({page})=>{
 const report=await page.evaluate(async()=>{
   const passed=[];
   const check=(result,text)=>{if(!result)throw Error(text);passed.push(text);};
   const packaged=await (await fetch('./app-assets/politics.json')).json();
   const count=packaged.items.length;
   check(count>=17&&packaged.items.reduce((n,x)=>n+(x.practice||[]).length,0)>=51,'内置时政与练习');
   const oldFetch=window.fetch;
   const setRemote=d=>{window.fetch=async (u,opt)=>String(u).startsWith('https://')?
     new Response(JSON.stringify(d),{status:200}):oldFetch(u,opt);};
   const older={...packaged,updatedAt:'2024-01-01',count:1,items:[{...packaged.items[0],title:'旧版',practice:[]}]};
   try{
     if(politicsNetwork)await politicsNetwork;
     setRemote(older);
     localStorage.setItem('sg_politics_cache',JSON.stringify(older));
     _politics=null;
     let loaded=await loadPolitics(true);
     check(loaded.items.length===count&&loaded.items[0].title!=='旧版'&&loaded.items[0].practice.length,'旧缓存和旧镜像都不能降级');
     const newer={...packaged,updatedAt:'2030-06-03',items:[{...packaged.items[0],date:'2030-06-01',id:'9876543'}],count:1};
     setRemote(newer);
     loaded=await loadPolitics(true);
     check(loaded.items.length===count+1&&loaded.items[0].id==='9876543','新条目与旧版历史取并集');
     const before=localStorage.getItem('sg_politics_cache');
     setRemote({...newer,items:[{...newer.items[0],practice:[{answer:'Z'}]}]});
     _politics=null;
     check((await loadPolitics(true)).items.length===count+1&&localStorage.getItem('sg_politics_cache')===before,'错误练习不写入缓存');
     await openPolitics();
     check(document.querySelectorAll('.pol-item').length===count+1,'离线列表与文章数一致');
     const next=openPolitics(true);
     go('me');await next;
     check(!document.querySelector('.pol-item')&&S.tab==='me','刷新返回时不覆盖已切换的页面');
   }finally{window.fetch=oldFetch;}
   return passed;
 });
 assert.equal(report.length,6);
 console.log('✓',report.join('、'));
});
