import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';
await withApp(async({page,boot})=>{
  const run=()=>page.evaluate(async()=>{
    const qs=await fetchQuestions([1285,1293],[47,47]);
    startPractice(qs,'每日练习',qs[0].subject,'new');
    S.practice.selected=3;await confirmAnswer();moveToQuestion(1);leavePractice();
  });
  await run();
  await page.waitForFunction(()=>todayCount()===1,null,{timeout:3500});
  const read=()=>page.evaluate(()=>[todayCount(),S.stats.last7.at(-1)?.c,$('.summary-metrics b')?.textContent]);
  assert.deepEqual(await read(),[1,1,'1']);
  await run();
  await page.waitForFunction(()=>S.stats.total===2);
  assert.deepEqual(await read(),[1,1,'1'],'重做同题不增加当天独立题数');
  await boot();
  assert.deepEqual(await read(),[1,1,'1']);
  await page.evaluate(async()=>{
    const call=window.__LOCAL_API_PROMISE__,actual=await call;
    let release,first=true;
    window.__LOCAL_API_PROMISE__=Promise.resolve(async(path,opts)=>{
      if(path.startsWith('/api/records/stats')&&first){
        first=false;return new Promise(r=>release=r);
      }
      return actual(path,opts);
    });
    try {
      const slow=refreshStats();await Promise.resolve();
      await refreshStats();
      release({daily:[],last7:[],total:0});await slow;
    } finally {window.__LOCAL_API_PROMISE__=call;}
  });
  assert.deepEqual(await read(),[1,1,'1'],'迟到的旧统计不能回滚新数据');
  const out=await page.evaluate(async()=>{
    const [q]=await fetchQuestions([1293],[47]);
    startPractice([q],'慢速写入',q.subject,'new');
    const call=window.__LOCAL_API_PROMISE__, real=await call;
    let resume;
    const barrier=new Promise(r=>resume=r);
    let begin;const started=new Promise(r=>begin=r);
    window.__LOCAL_API_PROMISE__=Promise.resolve(async(path,opts)=>{
      if(path==='/api/records'){begin();await barrier;}
      return real(path,opts);
    });
    try {
      S.practice.selected=1;const job=confirmAnswer();await started;
      leavePractice();
      const stayed=S.practice.open;
      resume();await job;
      const current=loadSession();
      return {stayed,closed:!S.practice.open,confirmed:current.answers[0].confirmed,records:(await window.__LOCAL_STORE__.getAll('records')).length};
    } finally {window.__LOCAL_API_PROMISE__=call}
  });
  assert.deepEqual(out,{stayed:true,closed:true,confirmed:true,records:3});
  console.log('✓ 直接退出、七日统计、当天去重、重启与乱序统计响应');
});
