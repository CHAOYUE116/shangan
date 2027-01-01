// 在隔离的新版测试页中验证真实 IndexedDB，不使用本地静态服务及个人数据库。
import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';
import {withFixture} from './tools/tests/fixture.mjs';

await withFixture(fixture=>withApp(async({page})=>{
const result = await page.evaluate(async () => {
  const { createIdbStore } = await import('/idb-store.js');
  const bk = await import('/backup.js');
  const dbName = 'backup-e2e-' + Date.now();
  const store = createIdbStore({ dbName });
  const out = {};
  const now = Date.now();

  await store.putMany('records', [1, 2, 3].map((i) => ({
    id: 'r' + i, question_id: 100 + i, paper_id: 1, subject: 'S', chapter: 'C',
    is_correct: i === 1 ? 1 : 0, created_at: now - i * 60000,
  })));
  await store.putMany('favorites', [{ question_id: 101, subject: 'S', chapter: 'C', created_at: now }]);
  await store.putMany('notes', [{ question_id: 102, subject: 'S', chapter: 'C', note: 'n1', created_at: now, updated_at: now }]);
  await store.putMany('custom_batches', [{ id: 1, name: 'B', subject: 'S' }]);
  await store.putMany('custom_questions', [{ id: 1, batch_id: 1, prompt: 'P', options: ['A'], answer: 'A', images: [] }]);
  localStorage.setItem('ai_agents_v1', JSON.stringify({ 1: { id: 1, name: 'a', api_key: 'secret' } }));

  const payload = await bk.buildPayload(store, { includeImages: true, includeKeys: false });
  out.counts = payload.counts;
  out.agentMasked = payload.data.agents[0].api_key === '' && payload.data.agents[0]._has_key === true;
  out.valid = !!(await bk.validatePayload(payload));

  const text = JSON.stringify(payload);
  const file = new File([text], 'b.json', { type: 'application/json' });
  const read = await bk.readBackupFile(file);
  out.fileRoundtrip = read.checksum === payload.checksum;

  const bad = JSON.parse(text);
  bad.data.records[0].is_correct = 9;
  let tamperRejected = false;
  try { await bk.validatePayload(bad); } catch { tamperRejected = true; }
  out.tamperRejected = tamperRejected;

  const plan = await bk.planImport(store, payload.data, 'merge');
  out.mergeSame = { recAdd: plan.records.add, recSkip: plan.records.skip, noteSkip: plan.notes.skip, qAdd: plan.questions.add };

  // 合并导入（数据相同 → 全部跳过）后撤销：应恢复导入前快照（含本机 key）
  await bk.applyImport(store, payload, 'merge');
  out.afterMerge = {
    records: (await store.getAll('records')).length,
    questions: (await store.getAll('custom_questions')).length,
  };
  await bk.undoLastImport(store);
  out.afterUndo = { records: (await store.getAll('records')).length };
  const agentsAfterUndo = JSON.parse(localStorage.getItem('ai_agents_v1') || '{}');
  out.undoRestoresKey = !!(agentsAfterUndo[1] && agentsAfterUndo[1].api_key === 'secret');

  // 覆盖导入：用备份内容重建（key 为脱敏值）
  await bk.applyImport(store, payload, 'replace');
  out.afterReplace = {
    records: (await store.getAll('records')).length,
    favorites: (await store.getAll('favorites')).length,
    notes: (await store.getAll('notes')).length,
    batches: (await store.getAll('custom_batches')).length,
    questions: (await store.getAll('custom_questions')).length,
  };

  await store.close();
  await new Promise((resolve) => { const r = indexedDB.deleteDatabase(dbName); r.onsuccess = r.onerror = r.onblocked = resolve; });
  return out;
});

console.log(JSON.stringify(result, null, 2));
const ok = result.valid && result.fileRoundtrip && result.tamperRejected
  && result.mergeSame.recAdd === 0 && result.mergeSame.qAdd === 0
  && result.afterReplace.records === 3 && result.afterReplace.questions === 1
  && result.afterMerge.records === 3 && result.afterMerge.questions === 1
  && result.afterUndo.records === 3 && result.undoRestoresKey && result.agentMasked;
console.log(ok ? 'E2E PASS' : 'E2E FAIL');
assert(ok,'备份恢复或密钥脱敏不符合预期');

const checks=await page.evaluate(async()=>{
  const b=await import('/backup.js');
  const store=window.__LOCAL_STORE__;
  const sample='only-synthetic-placeholder-17';
  const profile={examName:'我的目标',examType:'公务员',province:'广西',dailyGoal:30,examDate:'2027-07-08'};
  const legacy=JSON.stringify({...profile,aiKey:sample,aiBase:'test-only',aiGw:0,aiModel:'test-only'});
  const clean=JSON.stringify(profile);
  const out={};
  localStorage.setItem('sg_profile',legacy);
  localStorage.setItem('ai_agents_v1',JSON.stringify({1:{id:1,api_key:sample,base_url:'https://example.invalid'}}));
  const normal=await b.selectedPayload(store,{includeKeys:false});
  const auto=await b.maybeAutoBackup(store,{force:true});
  const migrated=await b.selectedPayload(store,{includeKeys:true});
  out.manual=!JSON.stringify(normal).includes(sample) && normal.data.prefs.sg_profile===clean;
  out.weekly=!!auto && !window.__files[auto.name].includes(sample);
  out.migration=migrated.data.agents[0].api_key===sample && !JSON.stringify(migrated.data.prefs).includes(sample);
  out.readOnly=localStorage.getItem('sg_profile')===legacy;
  const restored=loadProfile();
  out.onLoad=restored.dailyGoal===30 && !('aiKey' in restored) && localStorage.getItem('sg_profile')===clean;
  saveProfile({...restored,aiKey:sample,aiModel:'temporary',aiGw:1});
  out.onSave=!localStorage.getItem('sg_profile').includes(sample) && !('aiKey' in S.profile);
  const makeLegacy=async value=>{
    const data={prefs:{sg_profile:value}};
    return {...normal,data,sections:['prefs'],checksum:await b.sha256Hex(JSON.stringify(data))};
  };
  const old=await makeLegacy(legacy);
  for(const mode of ['merge','replace']){
    localStorage.removeItem('sg_profile');
    const plan=await b.planImport(store,old.data,mode);
    await b.applyImport(store,old,mode);
    out[mode]=localStorage.getItem('sg_profile')===clean && !JSON.stringify(plan).includes(sample)
      && old.data.prefs.sg_profile===legacy && await b.validatePayload(old);
    await b.undoLastImport(store);
    out[mode+'Undo']=!localStorage.getItem('sg_profile');
  }
  localStorage.setItem('sg_profile',legacy);
  const different=await makeLegacy(JSON.stringify({...profile,dailyGoal:50}));
  await b.applyImport(store,different,'replace');
  const undo=await store.journalRead('undo');
  out.undoSafe=!!undo?.data && !JSON.stringify(undo.data).includes(sample);
  await b.undoLastImport(store);
  out.undoPreserves=localStorage.getItem('sg_profile')===clean && JSON.parse(localStorage.getItem('ai_agents_v1'))['1'].api_key===sample;
  try{await b.applyImport(store,await makeLegacy('bad'),'replace');out.invalid=false;}
  catch{out.invalid=localStorage.getItem('sg_profile')===clean;}
  const tampered=await makeLegacy(legacy);
  tampered.data.prefs.sg_profile=clean;
  try{await b.applyImport(store,tampered,'replace');out.checksum=false;}
  catch(err){out.checksum=/校验失败/.test(err.message);}
  return out;
});
for(const [key,ok] of Object.entries(checks))assert.equal(ok,true,key);
console.log('✓ 旧档案、普通与自动备份、密钥迁移、导入及撤销',Object.keys(checks).length);

await page.evaluate(async()=>{
  const b=await import('/backup.js');
  const name='auto-20270101-0745.json';
  const payload=await b.buildPayload(window.__LOCAL_STORE__);
  payload.exportedAt='2026-12-31T23:45:10.000Z';
  window.__files['backups/'+name]=JSON.stringify(payload);
  window.Capacitor.Plugins.Filesystem.readdir=async()=>({files:[{name}]});
});
await page.locator('[data-tab=me]').click();
await page.locator('[data-act=backup]').click();
await page.locator('#bk-history').click();
await page.locator('#bk-hist [data-name]').click();
assert.match(await page.locator('.data-file em').innerText(),/^2027-01-01 07:45 · v/);
console.log('✓ 历史备份预览按本地时区显示 ISO 日期');
},fixture));
