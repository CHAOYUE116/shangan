import {withApp} from './tools/tests/with-app.mjs';
import assert from 'node:assert/strict';

await withApp(async({page,boot})=>{
  const count=await page.evaluate(async()=>{
    const request={questionId:2056968,paperId:84414,selected:[3],correct:true,attemptId:'rescue-fixture'};
    await api('/api/records',{method:'POST',body:JSON.stringify(request)});
    return (await window.__LOCAL_STORE__.getAll('records')).length;
  });
  assert.equal(count,1);
  const attempted=[];
  page.on('request',r=>{if(/\.db(?:$|\?)|sql-wasm/.test(r.url()))attempted.push(r.url());});
  await page.addInitScript(()=>{
    if(!sessionStorage.getItem('failedOnce')){
      sessionStorage.setItem('failedOnce','yes');
      Object.defineProperty(window,'NativeDB',{configurable:true,get(){return {open:()=>'error: fixture'};},set(){}});
    }
  });
  await page.reload();
  await page.waitForSelector('#rescue-backup');
  assert.deepEqual(attempted,[]);
  await page.evaluate(()=>{
    window.Capacitor.Plugins.Share={share:async()=>{window.__shared=true;}};
    window.Capacitor.Plugins.Filesystem.getUri=async()=>({uri:'file://test/backup.json'});
  });
  await page.click('#rescue-backup');
  await page.waitForFunction(()=>!!window.__shared);
  const saved=await page.evaluate(async()=>{
    const file=Object.keys(window.__files).find(file=>file.startsWith('exports/'));
    const raw=Uint8Array.from(atob(window.__files[file]),s=>s.charCodeAt(0));
    const payload=JSON.parse(new TextDecoder().decode(raw));
    const {validatePayload}=await import('../backup.js');
    await validatePayload(payload);
    return payload.data.records.map(r=>[r.question_id,r.paper_id]);
  });
  assert.deepEqual(saved,[[2056968,84414]]);
  await page.click('#retry-open');
  await page.waitForFunction(()=>window.__BOOT__?.some(e=>e[0]==='home-rendered'));
  assert.equal(await page.evaluate(async()=>(await window.__LOCAL_STORE__.getAll('records')).length),count);
  console.log('✓ 模拟原生题库失败，不下载 Web 大库，导出原始作答并校验，再启动保留原记录');
});
