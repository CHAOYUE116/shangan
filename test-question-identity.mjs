// 只读题库，可选参数 --server=http://127.0.0.1:PORT 也检查隔离的 HTTP 服务。
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createLocalApi} from './public/lib/local-queries.js';
import {createLocalHandler} from './public/local-handler.js';
const db = new DatabaseSync('app-assets/tiku_app.db', {readOnly:true});
const stmt = new Map();
const prepare = sql => {
  if (!stmt.has(sql)) stmt.set(sql, db.prepare(sql));
  return stmt.get(sql);
};
const engine = { get:(sql,...p)=>prepare(sql).get(...p), all:(sql,...p)=>prepare(sql).all(...p) };
const query = createLocalApi(engine, engine);
const local = createLocalHandler({query});
const server = process.argv.find(s=>s.startsWith('--server='))?.slice(9);
const backends = [local];
const source = server && new DatabaseSync('tiku.db', {readOnly:true});
if (server) {
  assert.match(server,/^http:\/\/127\.0\.0\.1:\d+$/);
  backends.push(async (p, opts)=>{
    const response = await fetch(server+p,opts);
    if (!response.ok) throw new Error('HTTP '+response.status);
    return response.json();
  });
}
try {
  const ids = engine.all('SELECT questionId FROM questions WHERE answerIndex >= 0 GROUP BY questionId HAVING count(DISTINCT answerIndex)>1');
  const rows = [...ids, {questionId:3837275},{questionId:677},{questionId:683}]
    .flatMap(({questionId})=>engine.all('SELECT questionId, paperId, answerIndex, options FROM questions WHERE questionId=? AND answerIndex>=0',questionId));
  assert.ok(rows.length>0);
  for (const api of backends) {
    for (const {questionId, paperId, answerIndex, options} of rows) {
      const got = await api('/api/question?id='+questionId+'&paperId='+paperId);
      assert.equal(got.id,questionId);
      assert.equal(got.paperId,paperId);
      // 原图库和打包库做过不同的文字校订，各自对照实际卷面。
      const expected = api === local ? {options,answerIndex}
        : source.prepare('SELECT options,answerIndex FROM questions WHERE questionId=? AND paperId=?').get(questionId,paperId);
      assert.deepEqual(got.options, JSON.parse(expected.options));
      assert.equal(got.answerIndex, expected.answerIndex);
      const result = await api('/api/check',{method:'POST',body:JSON.stringify({questionId,paperId,selected:expected.answerIndex})});
      assert.equal(result.ok,true,questionId+'@'+paperId);
    }
    await assert.rejects(async ()=>api('/api/question?id='+rows[0].questionId+'&paperId=999999999'));
  }
  console.log('✓ 单题回读、选项顺序、跨卷判分与错卷拒绝',rows.length,'行 ×',backends.length,'后端');
} finally { db.close(); source?.close(); }
