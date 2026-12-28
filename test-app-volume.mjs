import {withApp} from './tools/tests/with-app.mjs';
import assert from 'node:assert/strict';
await withApp(async({page,db})=>{
 const source=db.prepare("SELECT q.questionId,q.paperId,q.type,q.chapter,p.subjectName subject,q.answerIndex FROM questions q JOIN papers p ON p.id=q.paperId WHERE p.subjectName='公务员·行测' AND q.type=1 AND q.answerIndex>=0 AND coalesce(q.q_bad,0)=0 ORDER BY q.id LIMIT 300").all();
 const ids=[...new Map(source.map(q=>[q.questionId,q])).values()].slice(0,140);
 assert.equal(ids.length,140);
 // 保持自动备份启用，刻意让到期提醒在实际练习期间发生。
 await page.evaluate(async()=>{
   const B=await import('/backup.js');
   B.setAutoBackupEnabled(true);
   startPractice(await fetchQuestions([677,683]),'大数据量写入','公务员·行测');
   if(!S.practice.open)throw Error('练习未打开');
   localStorage.removeItem('backup_auto_last');
   localStorage.removeItem('backup_auto_sig');
 });
 for(const volume of [0,10000,50000]) {
 const result=await page.evaluate(async({volume,ids})=>{
  const store=window.__LOCAL_STORE__;
  await store.clear('records');
  for(let start=0;start<volume;start+=1000) {
    const batch=Array.from({length:1000},(_,i)=>({id:'synthetic-'+(start+i),question_id:40000000+start+i,
      subject:'公务员·行测',chapter:'常识判断',is_correct:i%3?1:0,selected:[1],created_at:Date.now()-864e5-100*(start+i)}));
    await store.putMany('records',batch);
  }
  const before=store.getAll;
  const tx=IDBDatabase.prototype.transaction;
  let scans=0,writes=0,allReads=0;
  const raw=IDBObjectStore.prototype.getAll;
  store.getAll=async function(k){if(k==='records')scans++;return before.call(this,k)};
  IDBObjectStore.prototype.getAll=function(...args){if(this.name==='records')allReads++;return raw.apply(this,args)};
  IDBDatabase.prototype.transaction=function(k,mode,...rest){
    if(mode==='readwrite'&&[k].flat().includes('records'))writes++;
    return tx.call(this,k,mode,...rest);
  };
  try{
   const data=ids.map((q,i)=>({...q,selected:[q.answerIndex],correct:true,costMs:1000,attemptId:'test-'+volume+'-'+i}));
   const post=(path,body)=>api('/api/records'+path,{method:'POST',body:JSON.stringify(body)});
   if(volume===50000){
     document.dispatchEvent(new Event('visibilitychange'));
     await new Promise(resolve=>setTimeout(resolve,500));
   }
   const start=performance.now();
   for (const row of data.slice(0,10)) await post('',row);
   const end=performance.now(),tenWrites=writes;
   const graded=await api('/api/check/batch',{method:'POST',body:JSON.stringify({answers:data.slice(10)})});
   const computed=performance.now();
   const receipt=await post('/batch',{records:data.slice(10)});
   const saved=performance.now();
   const writeScans=scans,batchWrites=writes-tenWrites,unbounded=allReads;
   const wrong=await api('/api/records/wrong?limit=20');
   const finish=performance.now();
   const repeated=await api('/api/records/wrong?limit=20');
   const warm=Math.round(performance.now()-finish);
   return {volume,graded:graded.filter(q=>q.ok).length,gradeMs:Math.round(computed-end),warm,warmMatch:repeated.total===wrong.total,writeScans,unbounded,tenWrites,batchWrites,batch:receipt.added,wrong:wrong.total,
     tenMs:Math.round(end-start),batchMs:Math.round(saved-computed),readMs:Math.round(finish-saved)};
  } finally { store.getAll=before; IDBObjectStore.prototype.getAll=raw; IDBDatabase.prototype.transaction=tx; }
 },{volume,ids});
 console.log(JSON.stringify(result));
 assert.equal(result.writeScans,0);
 assert.equal(result.unbounded,0);
 assert.equal(result.tenWrites,10);
 assert.equal(result.batchWrites,1);
 assert.equal(result.batch,130);
 assert.equal(result.graded,130);
 assert(result.warmMatch);
 assert.equal(result.wrong,volume/1000*334);
 }
 const deferred=await page.evaluate(async()=>{
   const B=await import('/backup.js');
   if(B.lastAutoBackupTime())throw Error('练习期间不应扫描历史做周备份');
   if(!handleAndroidBack()||S.practice.open)throw Error('未能返回');
   for(let i=0;i<300&&!B.lastAutoBackupTime();i++)await new Promise(resolve=>setTimeout(resolve,50));
   const names=Object.keys(window.__files).filter(k=>k.startsWith('backups/'));
   if(!names.length)throw Error('未补做周备份');
   const payload=await B.readAutoBackup(names.at(-1).slice('backups/'.length));
   return {files:names.length,records:payload.counts.records};
 });
 assert.deepEqual(deferred,{files:1,records:50140});
 console.log('✓ 练习期间延后周备份，退出后只生成一份，回读',deferred.records);
});
