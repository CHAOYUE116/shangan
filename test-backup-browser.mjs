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
},fixture));
