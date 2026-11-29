// 核查重复 questionId 的性质：题库里是否真有多条不同记录，以及 jsonl 里 why 是否一致
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('app-assets/tiku_app.db', { readOnly: true });
const all = JSON.parse(fs.readFileSync('report/llm-audit/set-stuck.json', 'utf8'));
const jsonl = fs.readFileSync('report/llm-audit/pool-wb/workbuddy_hy4flash-free.jsonl', 'utf8')
  .split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// 题单里重复最多的几个 questionId
const cnt = new Map();
for (const it of all) cnt.set(String(it.id), (cnt.get(String(it.id)) || 0) + 1);
const dups = [...cnt.entries()].filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1]).slice(0, 8);

for (const [qid, c] of dups) {
  // 题库里该 questionId 的记录数、不同主键 id、内容是否相同
  const rows = db.prepare('SELECT id, content FROM questions WHERE questionId = ?').all(qid);
  const pks = new Set(rows.map(r => r.id));
  const contents = new Set(rows.map(r => String(r.content || '').slice(0, 120)));
  // jsonl 里该 questionId 的多条 why / out 判定
  const js = jsonl.filter(o => String(o.id) === qid);
  const whys = new Set(js.map(o => String(o.out?.why ?? o.why ?? '')));
  const judgeBad = new Set(js.map(o => {
    const r = o.out || {};
    return String(r.complete === false || r.optionsOk === false || r.answerInOptions === false || r.ocrTrash === true);
  }));
  console.log(`qid=${qid} 题单出现=${c} 题库记录=${rows.length} 不同主键=${pks.size} 不同内容=${contents.size} jsonl行=${js.length} 不同why=${whys.size} 判坏取值=${[...judgeBad].join('/')}`);
  if (whys.size > 1) console.log('  why样本:', [...whys].slice(0, 3).map(w => w.slice(0, 40)).join(' | '));
}
db.close();
