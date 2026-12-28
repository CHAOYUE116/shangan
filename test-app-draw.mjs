import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';
await withApp(async({page})=>{
 const out={};
 const log=(k,v)=>{out[k]=v;console.log(k,v)};
 log('daily',await page.evaluate(async()=>{await startDailyTask();const p=S.practice;const data={title:p.title,n:p.qs.length,unique:new Set(p.qs.map(q=>q.id)).size,hasOptions:!!document.querySelector('[data-opt]'),open:p.open};p.open=false;clearInterval(p.timer);clearSession();document.querySelector('#practice').hidden=true;return data}));
 log('custom',await page.evaluate(async()=>{
   const st=S.cd={subject:'公务员·行测',n:50,difficulty:'random',year:10};
   startCustomDrill();for(let i=0;i<80&&!S.practice.open;i++)await new Promise(r=>setTimeout(r,40));
   const p=S.practice,d={request:st.n,returned:p.qs.length,open:p.open,kind:p.kind,title:p.title};
   p.open=false;clearInterval(p.timer);clearSession();document.querySelector('#practice').hidden=true;return d;
 }));
 log('smartYear',await page.evaluate(async()=>{
   const st=S.smart={count:50,scope:'all',types:[2],difficulty:'random',year:'3'};
   await startSmartPaper(); const p=S.practice;
   const d={request:st.count,requestedType:st.types,returned:p.qs.length,returnedTypes:[...new Set(p.qs.map(q=>q.type))],open:p.open,kind:p.kind,title:p.title};
   p.open=false;clearInterval(p.timer);clearSession();document.querySelector('#practice').hidden=true;return d;
 }));

 const actual=await page.evaluate(async()=>{
   S.profile={...S.profile,examType:'事业编',scheme:'事业编·山西综合知识'};
   S.smart={count:20,scope:'all',types:[1],difficulty:'random',year:'all'};
   await startSmartPaper();
   const p=S.practice;
   return {requested:dailySubject(),actual:p.subject,count:p.qs.length,open:p.open};
 });
 assert.equal(out.daily.open,true);
 assert.equal(out.daily.n,out.daily.unique);
 assert.equal(out.custom.returned,50);
 assert.deepEqual(out.smartYear.returnedTypes,[2]);
 assert.ok(out.smartYear.returned>0 && out.smartYear.returned<=50);
 assert.deepEqual(actual,{requested:'事业编·公基',actual:'事业编·公基',count:20,open:true});
 console.log('✓ 山西综合知识按公基组卷',actual.count);
});