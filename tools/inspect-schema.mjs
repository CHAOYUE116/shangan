import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('app-assets/tiku_app.db', { readOnly: true });
console.log('--- questions columns ---');
for (const r of db.prepare('PRAGMA table_info(questions)').all()) console.log(r.cid, r.name, r.type);
console.log('--- sample img counts ---');
const row = db.prepare(`SELECT questionId, chapter, type, content, material, options, answer, analysis FROM questions WHERE content LIKE '%<img%' LIMIT 1`).get();
if (row) for (const k of Object.keys(row)) console.log(k, '=', String(row[k]).slice(0, 200));
