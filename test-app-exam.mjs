import {withApp} from './tools/tests/with-app.mjs';
import assert from 'node:assert/strict';
import {chooseDiagnosticGroup} from './public/lib/practice-state.js';
const singles = (...ids)=>ids.map(id=>({id}));
const mat=Array.from({length:5},(_,i)=>({id:i+8,groupId:1,groupTotal:5,groupIndex:i}));
assert.deepEqual(chooseDiagnosticGroup({easy:singles(1,2,3),balanced:singles(4,5,6,7),hard:singles(8,9)},new Set()).map(q=>q.id),[1,2,4,5,6,8]);
assert.deepEqual(chooseDiagnosticGroup({easy:mat,balanced:singles(1,2,3)},new Set()).map(q=>q.id),[1,8,9,10,11,12]);
assert.deepEqual(chooseDiagnosticGroup({easy:mat.slice(0,4),random:singles(1,2)},new Set(['1'])),singles(2));
await withApp(async ({page}) => {
 const diag = await page.evaluate(async()=>{
 await startDiag(false);const p=S.practice;const n=p.qs.length;const unique=new Set(p.qs.map(q=>q.id)).size;
 const byChapter={};for(const q of p.qs){byChapter[q.chapter]=(byChapter[q.chapter]||0)+1};
 if(!p.open)return {error:document.querySelector('#toast').innerText,n};
 const groupsIntact=practiceState.wholeGroups(p.qs).flat().length===n;
 const initial=p.qs.map(q=>[q.id,q.paperId,q.chapter]);
 saveSession();clearInterval(p.timer);p.open=false;
 await resumeSession();
 const restored=JSON.stringify(initial)===JSON.stringify(p.qs.map(q=>[q.id,q.paperId,q.chapter]));
 document.querySelector('[data-opt="0"]')?.click();await submitExam();
 const lockedAfter=examSubmitting,diagDone=!!S.diagResult;
 await startExam(10);const started=p.open,examSize=p.qs.length;
 document.querySelector('[data-opt="0"]')?.click();await submitExam();
 const d={n,unique,byChapter,groupsIntact,restored,diagDone,lockedAfter,started,examSize,afterSubmitStillOpen:p.open,
   report:Object.fromEntries((S.diag?.modules||[]).map(m=>[m.name,m.n])),examResult:!!S.examResult,flag:examSubmitting};
 clearInterval(p.timer);return d;
 });

 assert.equal(diag.diagDone,true,JSON.stringify(diag));
 const expected={'政治理论':6,'常识判断':6,'言语理解与表达':6,'数量关系':6,'判断推理':6,'资料分析':6};
 assert.deepEqual(diag.byChapter,expected);
 assert.equal(diag.unique,36);
 assert.equal(diag.groupsIntact,true);
 assert.equal(diag.restored,true);
 assert.deepEqual(diag.report,expected);
 assert.equal(diag.lockedAfter,false);
 assert.equal(diag.started,true);
 assert.equal(diag.afterSubmitStillOpen,false);
 assert.equal(diag.examResult,true);
 assert.equal(diag.flag,false);
 console.log('✓ 基础测评后立即模考交卷',diag.n,diag.examSize);
 const res=await page.evaluate(async()=>{
   closeSheet();
   const qs=await fetchQuestions([3837275,2056968],[127787,84414]);
   startPractice(qs,'重试测试','公务员·行测','exam');
   const P=S.practice;
   P.exam=true;P.remaining=P.limitSec=600;
   P.answers={0:{selected:0},1:{selected:3}};P.selected=0;
   const prev=window.__LOCAL_API_PROMISE__;
   const real=await prev;
   let checks=0,writes=0,fault=true;
   window.__LOCAL_API_PROMISE__=Promise.resolve(async (p,o)=>{
     if(p==='/api/check/batch'){
       const graded=await real(p,o);
       checks+=graded.length;
       if(fault)graded[1]=null;
       return graded;
     }
     if(p.startsWith('/api/records')&&o?.method==='POST')writes++;
     return real(p,o);
   });
   try {
     const before=loadExamHistory().length;
     await Promise.all([submitExam(),submitExam()]);
     const retained=P.open&&!examSubmitting&&loadSession()?.answers?.[1]?.selected===3&&loadExamHistory().length===before;
     const partial=writes;fault=false;
     await Promise.all([submitExam(),submitExam()]);
     const score=S.examResult?.right;
     const hist=loadExamHistory();
     await openHistDetail(hist.at(-1).ts);
     const fromHist=S.examResult.items.map(it=>[it.q.id,it.q.paperId]);
     return {retained,partial,score,fromHist,checks,closed:!P.open&&!examSubmitting,added:hist.length-before};
   }finally{window.__LOCAL_API_PROMISE__=prev;clearInterval(P.timer)}
 });
 assert.deepEqual(res,{retained:true,partial:0,score:2,fromHist:[[3837275,127787],[2056968,84414]],checks:4,closed:true,added:1});
 console.log('✓ 重复点击、第二题读失败、重试和按卷复盘', res.fromHist);
 const others=await page.evaluate(async()=>{
   const original=dailySubject;
   const result=[];
   try {
     for (const sub of ['事业编·职测','事业编·公基']) {
       dailySubject=()=>sub;
       const {qs}=await buildDiagPaper();
       const answers=qs.map(()=>({feedback:{ok:false}}));
       const report=buildDiagReport({subject:sub,qs,answers},0);
       result.push({subject:sub,modules:report.modules.map(r=>r.name),counts:report.modules.map(r=>r.n),
         unique:new Set(qs.map(q=>q.id)).size,complete:practiceState.wholeGroups(qs).flat().length});
     }
   } finally {dailySubject=original;}
   return result;
 });
 for(const row of others) {
   assert.deepEqual(row.counts,[6,6,6,6,6,6],JSON.stringify(row));
   assert.ok(!row.modules.includes('未分类'));
   assert.equal(row.unique,36);
   assert.equal(row.complete,36);
 }
 assert.deepEqual(others[0].modules.sort(),Object.keys(expected).sort());
 console.log('✓ 行测、职测、公基各六模块，整组材料及恢复测评后章节一致');
});

await withApp(async({page,boot})=>{
 const pending=await page.evaluate(async()=>{
   const first=await buildNewQuestions(8);
   startPractice(first,'切换考试前的练习',dailySubject(),'new');
   S.practice.idx=2;
   saveSession();
   clearInterval(S.practice.timer);
   S.practice.open=false;
   $('#practice').hidden=true;
   S._draft=null;
   openProfile();
   return {raw:localStorage.getItem(SESSION_KEY),ids:first.map(x=>[x.id,x.paperId]),subject:first[0].subject};
 });
 assert.ok(pending.raw && pending.ids.length>=3);
 assert.equal(pending.subject,'公务员·行测');
 await page.locator('[data-profile-exam="事业编"]').click();
 await page.locator('[data-act=profile-save]').click();
 await boot();
 const exam=await page.evaluate(async()=>{
   const daily=await buildNewQuestions(10);
   return {scheme:currentScheme().name,subject:dailySubject(),subjects:[...new Set(daily.map(q=>q.subject))],
     count:daily.length,raw:localStorage.getItem(SESSION_KEY)};
 });
 assert.equal(exam.scheme,'事业编·联考A类');
 assert.equal(exam.subject,'事业编·职测');
 assert.deepEqual(exam.subjects,['事业编·职测']);
 assert.equal(exam.count,10);
 assert.equal(exam.raw,pending.raw);
 await page.evaluate(()=>{S._draft=null;openProfile()});
 await page.locator('[data-profile-exam="公务员"]').click();
 await page.locator('[data-act=profile-save]').click();
 await boot();
 const resumed=await page.evaluate(async()=>{
   await resumeSession();
   clearInterval(S.practice.timer);
   return {open:S.practice.open,idx:S.practice.idx,ids:S.practice.qs.map(q=>[q.id,q.paperId])};
 });
 assert.deepEqual(resumed,{open:true,idx:2,ids:pending.ids});
 console.log('✓ 行测练习中断后切换至事业编，10 道新题全部为职测，切回后从第 3 题恢复原卷');
});
