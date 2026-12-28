import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';

await withApp(async ({page,boot}) => {
  const checks = await page.evaluate(async () => {
    const B = await import('/backup.js');
    const {createIdbStore} = await import('/idb-store.js');
    const ai = await import('/ai-local.js');
    const ok=[];
    const check=(name,flag)=>{ if (!flag) throw Error(name); ok.push(name); };
    const store = window.__LOCAL_STORE__;
    const legacy = 'test-store-v4';
    await new Promise((resolve,reject)=>{
      const request=indexedDB.open(legacy,4);
      request.onupgradeneeded=()=>{
        const db=request.result;
        db.createObjectStore('records').put({id:'a',question_id:77},'a');
        db.createObjectStore('essays').put({id:'s',body:'旧作文'},'s');
      };
      request.onsuccess=()=>{request.result.close();resolve();};
      request.onerror=()=>reject(request.error);
    });
    const old=createIdbStore({dbName:legacy});
    check('v4 升级，旧作答和作文保留',(await old.getAll('records'))[0].question_id===77 &&
      (await old.getAll('essays'))[0].body==='旧作文');
    await old.close();
    const qid='custom-42';
    await store.put('custom_batches',{id:22,name:'旧题库'});
    await store.put('custom_questions',{id:42,batch_id:22,prompt:'旧题'});
    await store.putMany('records',['a','b'].map(id=>({id,question_id:qid,created_at:99})));
    await store.put('favorites',{question_id:qid});
    await store.put('notes',{question_id:qid,note:'旧笔记'});
    await store.put('essays',{id:'e1',body:'原文',question_id:qid});
    localStorage.setItem('ai_agents_v1',JSON.stringify({42:{id:42,base_url:'https://example.invalid',api_key:'local-dummy'}}));
    localStorage.setItem('theme','light');
    localStorage.setItem('sg_plan_v1','{"data":1}');
    await ai.importUserSkills([{name:'旧技能',text:'OLD'}],{replace:true});
    const state=async()=>JSON.stringify(await B.collectData(store,{includeKeys:true,includeImages:true}));
    const before=await state();
    const incoming={
      records:[{id:'a',question_id:qid,created_at:2000}],favorites:[{question_id:qid}],
      notes:[{question_id:qid,note:'新笔记'}],essays:[{id:'e1',body:'新作文',question_id:qid}],
      customBatches:[{id:22,name:'另一个批次'}], customQuestions:[{id:42,batch_id:22,prompt:'另一道题'}],
      skills:[{name:'新技能',text:'NEW'}],agents:[{id:42,base_url:'https://other.invalid',api_key:''}],
      prefs:{theme:'dark',sg_exam_history_v1:JSON.stringify([{items:[{id:qid}]}]),'custom_bank_mode:22':'ordered',forbidden:'NO'},
    };
    const payload=await B.buildPayloadFromData(incoming);
    for(const stage of ['import_journal','user_skills','favorites','localStorage','abort']){
      const orig=IDBObjectStore.prototype.put;
      const origAdd=IDBObjectStore.prototype.add;
      const origSet=Storage.prototype.setItem;
      let fired=false,failed=false;
      const inject=function(fn){ return function(...args){
        if(!fired && stage==='abort' && this.name==='notes'){
          fired=true;
          this.transaction.abort();
          return;
        }
        if(!fired&&this.name===stage){fired=true;throw Error('模拟写失败');}
        return fn.apply(this,args);
      }};
      IDBObjectStore.prototype.put=inject(orig);
      IDBObjectStore.prototype.add=inject(origAdd);
      Storage.prototype.setItem=function(k,v){
        if(!fired&&stage==='localStorage'&&k==='theme'&&v==='dark'){fired=true;throw Error('模拟容量不足');}
        return origSet.call(this,k,v);
      };
      try { await B.applyImport(store,payload,'replace'); } catch { failed=true; }
      finally {
        IDBObjectStore.prototype.put=orig;
        IDBObjectStore.prototype.add=origAdd;
        Storage.prototype.setItem=origSet;
      }
      check(stage+' 故障整批还原', fired&&failed&&(await state())===before&&!(await store.journalRead('pending')));
    }
    const invalid=await B.buildPayloadFromData({...incoming,customBatches:[]});
    let refused=false;
    try{await B.applyImport(store,invalid,'replace')}catch{refused=true}
    check('批次断链，导入前拒绝',refused&&before===await state());
    await B.applyImport(store,payload,'merge');
    const merged=JSON.parse(await state());
    const newQ=merged.customQuestions.find(q=>q.prompt==='另一道题');
    const remapped='custom-'+newQ.id;
    check('问题、批次及同名记录 ID 冲突后仍保留双方',newQ.id!==42&&newQ.batch_id!==22&&merged.records.length===3&&merged.essays.length===2);
    check('作答、笔记、收藏、批改引用随题号变更',['records','notes','favorites','essays'].every(key=>merged[key].some(row=>row.question_id===remapped)));
    check('模考历史和自定义批次偏好一同迁移',JSON.parse(merged.prefs.sg_exam_history_v1)[0].items[0].id===remapped && merged.prefs['custom_bank_mode:'+newQ.batch_id]==='ordered');
    check('拒绝未授权偏好键',!localStorage.getItem('forbidden'));
    check('导入没有新增明文快照文件',Object.keys(window.__files).every(k=>!k.includes('pre-import')));
    const undo=await store.journalRead('undo');
    check('撤销点配置不以明文保存',!JSON.stringify(undo).includes('local-dummy') && !(await store.getBackupKey(false)).extractable);
    await B.undoLastImport(store);
    check('撤销合并，稀疏主键、同秒作答和设置完全一致',before===await state());
    await B.applyImport(store,payload,'replace');
    const replaced=JSON.parse(await state());
    check('覆盖保留原主键和关联',replaced.customQuestions[0].id===42&&replaced.customBatches[0].id===22&&replaced.records[0].question_id===qid);
    check('脱敏备份不能把本地密钥转交给其他接口',replaced.agents[0].base_url==='https://example.invalid' && replaced.agents[0].api_key==='local-dummy');
    await B.undoLastImport(store);
    check('撤销覆盖恢复完整状态',before===await state());
    const v1=await B.buildPayloadFromData({records:[{id:'z',question_id:677}]});
    v1.formatVersion=1;
    await B.applyImport(store,v1,'replace');
    check('旧包缺少的分区不清空',(await store.getAll('essays')).length===1&&(await store.getAll('custom_questions'))[0].id===42);
    await B.undoLastImport(store);
    const snapshot=await B.buildPayload(store,{includeKeys:true});
    snapshot.rawAgents=localStorage.getItem('ai_agents_v1');
    await store.prepareImport({token:'interrupted',revision:await store.journalRead('revision'),snapshot,skills:true,agents:true,prefs:true});
    localStorage.setItem('sg_plan_v1','{"data":9}');
    localStorage.removeItem('ai_agents_v1');
    await ai.importUserSkills([{name:'半成品',text:'NEW'}],{replace:true});
    return ok;
  });
  for (const name of checks) console.log('✓',name);
  await boot();
  const restored=await page.evaluate(async()=>{
    const store=window.__LOCAL_STORE__;
    const skills=await (await import('/ai-local.js')).exportUserSkills();
    return {cleared:!(await store.journalRead('pending')),skills:skills.map(s=>s.name),
      plan:JSON.parse(localStorage.getItem('sg_plan_v1')).data,
      key:JSON.parse(localStorage.getItem('ai_agents_v1'))['42']?.api_key==='local-dummy',
      records:(await store.getAll('records')).map(r=>r.id)};
  });
  assert.deepEqual(restored,{cleared:true,skills:['旧技能'],plan:1,key:true,records:['a','b']});
  console.log('✓ 实际重新加载后在启动时恢复未提交的导入');
});
