import {withApp} from './tools/tests/with-app.mjs';
import assert from 'node:assert/strict';
await withApp(async ({page})=>{
  const data=await page.evaluate(async()=>{
    const store=window.__LOCAL_STORE__;
    const post=(path,body)=>api('/api/'+path,{method:'POST',body:JSON.stringify(body)});
    const read=()=>store.getAll('records');
    const c={questionId:2056968,selected:[3],correct:true,paperId:84414,subject:'事业编·职测',autoDrop:false};
    const w={...c,selected:[1],correct:false};
    if ((await doneIdSet()).has('2056968')) throw Error('首轮没有该题的历史');
    const explicit=await Promise.all(Array.from({length:5},()=>post('records',{...w,attemptId:'race'})));
    if (!(await doneIdSet()).has('2056968')) throw Error('历史追加后已做题号未刷新');
    const conflict=await post('records',{...c,attemptId:'race'}).then(()=>false,()=>true);
    S.settings.dropFixed=false;
    await post('records',{...c,attemptId:'correction'});
    const keep=await api('/api/records/wrong');
    const subject=await api('/api/subjects');
    const group=await api('/api/records/wrong/groups');
    const stats=await api('/api/records/stats');
    S.settings.dropFixed=true;
    const drop=await api('/api/records/wrong');
    const stats2=await api('/api/records/stats');
    const papers=await api('/api/records/papers');
    const rows=await read();
    const archived=await api('/api/records/wrong',{method:'DELETE',body:JSON.stringify({questionId:2056968})});
    await store.put('records',{id:'missing',question_id:99999999999,created_at:Date.now(),is_correct:0});
    if (!(await doneIdSet()).has('99999999999')) throw Error('直接写入后题号未刷新');
    await post('records/prune-stale',{});
    const missing=await api('/api/records/wrong');
    await post('records',{...w,attemptId:'new-wrong'});
    S.settings.dropFixed=false;
    await loadReview('wrong');
    const shape=S.review.data.wrong.find(x=>x.questionId===2056968);
    await reviewTrain(true);
    const opened=S.practice.qs.map(q=>[q.id,q.paperId]);
    clearInterval(S.practice.timer);S.practice.open=false;clearSession();
    return {explicit:explicit.reduce((n,r)=>n+r.added,0),conflict,keep:keep.total,answer:keep.list[0]?.answer,
      paper:keep.list[0]?.paperId,shape:shape?.paperId,opened,
      subject:subject.find(s=>s.subjectName==='事业编·职测').done,group:group.find(s=>s.key==='事业编·职测').count,
      total:stats.total,daily:stats.daily[0]?.c,stats:stats.wrong,stats2:stats2.wrong,drop:drop.total,
      count:rows.length,n:papers[84414]?.n,archived:archived.archived,missing:missing.total,
      available:missing.list[0]?.available,final:(await read()).length};
  });
  assert.deepEqual(data,{explicit:1,conflict:true,keep:1,answer:'D',paper:84414,shape:84414,opened:[[2056968,84414]],subject:1,group:1,total:2,daily:1,stats:1,stats2:0,drop:0,count:2,n:1,archived:1,missing:1,available:false,final:4});
  console.log('✓ 并发重试、错题列表、按卷重做与分组、保留失效题',data);
  const res=await page.evaluate(async()=>{
    const store=window.__LOCAL_STORE__,read=async()=>(await store.getAll('records')).length;
    const qs=await fetchQuestions([3837275,2056968],[127787,84414]);
    startPractice(qs,'事务重试','公务员·行测','exam');
    const P=S.practice;
    P.exam=true;P.remaining=P.limitSec=600;P.answers={0:{selected:0},1:{selected:3}};P.selected=0;
    const before=await read();
    const old=IDBObjectStore.prototype.add;
    let i=0;
    IDBObjectStore.prototype.add=function(...args){
      if(this.name==='records'&&++i===2)throw Error('注入第二笔故障');
      return old.apply(this,args);
    };
    try { await submitExam(); }finally{IDBObjectStore.prototype.add=old;}
    const rollback=await read()===before && P.open && !examSubmitting;
    const prev=window.__LOCAL_API_PROMISE__,handler=await prev;
    let requests=0,lost=true;
    window.__LOCAL_API_PROMISE__=Promise.resolve(async(p,o)=>{
      const r=await handler(p,o);
      if(p==='/api/records/batch'){requests++;if(lost)throw Error('模拟提交后响应丢失');}
      return r;
    });
    try {
      await submitExam();
      const committed=await read()===before+2 && P.open && !examSubmitting;
      lost=false;
      await submitExam();
      return {rollback,committed,requests,extra:(await read())-before,closed:!P.open,score:S.examResult?.right};
    }finally{window.__LOCAL_API_PROMISE__=prev;clearInterval(P.timer);}
  });
  assert.deepEqual(res,{rollback:true,committed:true,requests:2,extra:2,closed:true,score:2});
  console.log('✓ 批内第二笔失败全回滚，保存成功后响应丢失重试不重复',res);
});
