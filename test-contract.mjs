import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {createLocalApi} from './lib/local-queries.mjs';
import {createLocalHandler} from './public/local-handler.js';
import {withFixture} from './tools/tests/fixture.mjs';
import {startTestServer} from './tools/tests/with-server.mjs';
import {withApp} from './tools/tests/with-app.mjs';

const check=(call,id,paperId,selected)=>call('/api/check',{method:'POST',
  headers:{'Content-Type':'application/json'},body:JSON.stringify({questionId:id,paperId,selected})});
async function contract(call,subject) {
  const [info]=await call('/api/subjects');
  assert.deepEqual(info,{subjectName:subject,unique:25,unblocked:24,questions:23,papers:4,collections:0,done:0});
  const enc=encodeURIComponent(subject);
  const groups=await call('/api/chapters?subject='+enc);
  const recent=await call('/api/chapters?subject='+enc+'&year=10&mock=0');
  const total=rows=>rows.reduce((n,g)=>n+g.total,0);
  assert.equal(total(groups),23);
  assert.equal(total(recent),18);
  const topics=await call('/api/keypoints?subject='+enc+'&year=10&mock=0');
  assert.equal(topics[0].questions,18);
  const all=await call('/api/practice?subject='+enc+'&custom=1&year=all&n=50');
  assert.equal(all.length,23);
  assert.deepEqual(new Set(all.map(q=>q.id)),new Set(Array.from({length:25},(_,i)=>i+1).filter(id=>![21,22].includes(id))));
  const practice=await call('/api/practice?subject='+enc+'&custom=1&year=10&mock=0&n=50');
  assert.equal(practice.length,18);
  assert(practice.every(q=>q.paperId===11));
  const part=practice.filter(q=>q.groupId!=null);
  assert.deepEqual(part.map(q=>q.id),[1,2,3]);
  const second=await call('/api/question?id=2&paperId=11');
  assert.equal(second.id,2);
  assert.equal(second.groupIndex,1);
  assert.equal((await check(call,2,11,[2])).ok,true);
  assert.equal((await check(call,4,11,[0])).ok,true);
  assert.equal((await check(call,4,12,[3])).ok,true);
  assert.equal((await check(call,4,12,[0])).ok,false);
  assert.equal((await check(call,7,11,[2,0])).ok,true);
  assert.equal((await check(call,22,11,[1])).ok,null);
  await assert.rejects(()=>call('/api/question?id=2&paperId=12'));
  return {info,groups,recent,topics};
}

test('同一固定小库验证 HTTP、离线查询和新版入口，浏览器刷新后保留记录',{timeout:90000},async()=>{
  await withFixture(async fixture=>{
    const {subject,bank}=fixture;
    const db=new DatabaseSync(path.join(bank,'tiku.db'),{readOnly:true});
    const reader={get:(sql,...p)=>db.prepare(sql).get(...p),all:(sql,...p)=>db.prepare(sql).all(...p)};
    let local;
    try {
      local=await contract(createLocalHandler({query:createLocalApi(reader,reader)}),subject);
    } finally {db.close();}
    const server=await startTestServer({bank});
    try {
      const request=async (route,opts)=>{
        const response=await fetch(server.base+route,opts);
        if(!response.ok)throw Error(route+' '+response.status+' '+(await response.text()).slice(0,180));
        return response.json();
      };
      assert.deepEqual(await contract(request,subject),local);
    } finally {await server.close();}

    await withApp(async({page,boot})=>{
      const request=(route,opts)=>page.evaluate(async ([url,init])=>api(url,init),[route,opts]);
      assert.deepEqual(await contract(request,subject),local);
      await page.evaluate(async subject=>openLibrary(subject),subject);
      const total=()=>page.evaluate(()=>S.lib.chapters.reduce((a,b)=>a+b.total,0));
      assert.equal(await total(),18);
      await page.locator('[data-lib-scope=all]').click();
      await page.waitForFunction(()=>document.querySelector('[data-lib-scope="all"]')?.getAttribute('aria-pressed')==='true');
      assert.equal(await total(),23);
      await page.locator('[data-act=group][data-group="资料分析"]').first().click();
      await page.waitForSelector('[data-opt]');
      assert.deepEqual(await page.evaluate(()=>S.practice.qs.map(q=>q.id)),[1,2,3]);
      await page.locator('[data-opt="1"]').first().click();
      await page.waitForFunction(async()=> (await window.__LOCAL_STORE__.getAll('records')).length===1);
      await boot();
      const stored=await page.evaluate(async()=>window.__LOCAL_STORE__.getAll('records'));
      assert.deepEqual(stored.map(r=>[r.question_id,r.paper_id,r.is_correct]),[[1,11,1]]);
      const after=await request('/api/chapters?subject='+encodeURIComponent(subject));
      assert.equal(after.find(g=>g.group==='资料分析').done,1);
      const exam=await page.evaluate(async()=>{
        await startDiag(false);
        const p=S.practice;
        const n=p.qs.length;
        await submitExam();
        const diag=!!S.diagResult && !examSubmitting;
        await startExam(10);
        const count=p.qs.length;
        await submitExam();
        return {n,count,diag,done:!!S.examResult && !p.open && !examSubmitting};
      });
      assert(exam.n>0 && exam.count>0 && exam.diag && exam.done,JSON.stringify(exam));
    },fixture);
  });
});
