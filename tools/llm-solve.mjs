import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite';

const arg = (k, d = '') => { const i = process.argv.indexOf('--' + k); return i > 0 ? (process.argv[i + 1] ?? '') : d };
const has = (k) => process.argv.includes('--' + k);

const BASE = arg('base', 'http://127.0.0.1:11434/v1');
const KEY = fs.readFileSync(arg('key-file', '.ollama-key'), 'utf8').trim();
const MODEL = arg('model', 'qwen2.5:14b');
const LIMIT = Number(arg('limit', '200'));
const CONC = Number(arg('conc', '3'));
const OUT = arg('out', 'report/llm-solve');
const DB = arg('db', 'app-assets/tiku_app.db');
const WHERE = arg('where', '') || (arg('where-file', '') && fs.existsSync(arg('where-file', '')) ? fs.readFileSync(arg('where-file', ''), 'utf8').trim() : '');
fs.mkdirSync(OUT, { recursive: true });

const db = new DatabaseSync(DB, { readOnly: true });
const strip = (h) => String(h || '').replace(/<img[^>]*>/gi, '[图]').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

const cond = WHERE || "1=1";
const rows = db.prepare(`
  SELECT q.questionId id, q.content, q.material, q.options, q.answer, q.answerIndex, q.type, q.chapter, p.subjectName sub
  FROM questions q JOIN papers p ON p.id=q.paperId
  WHERE COALESCE(q.q_bad,0)=0 AND q.type='1' AND q.answerIndex>=0
    AND q.options IS NOT NULL AND json_array_length(q.options)=4
    AND LENGTH(COALESCE(q.content,''))>20 AND LENGTH(COALESCE(q.analysis,''))>60
    AND (${cond})
  ORDER BY RANDOM() LIMIT ?
`).all(LIMIT);

const SYS = '你是公务员考试答题者。只输出一个 JSON 对象，不要多余文字。';
function user(q) {
  let opts = []; try { opts = JSON.parse(String(q.options || '[]')) } catch {}
  return `请作答这道单选题。
【题干】${cut(strip(q.content), 800)}
【材料】${cut(strip(q.material), 1000) || '(无)'}
【选项】${opts.map((o, i) => 'ABCD'[i] + '. ' + cut(strip(o), 150)).join(' | ')}
严格输出 JSON：{"pick":"A|B|C|D","conf":0到1,"why":"20字内"}`;
}

async function callOne(q, retry = 1) {
  for (let a = 0; a <= retry; a++) {
    const t0 = Date.now();
    try {
      const r = await fetch(`${BASE}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 200, messages: [{ role: 'system', content: SYS }, { role: 'user', content: user(q) }] }),
        signal: AbortSignal.timeout(180000),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(r.status + ' ' + (j?.message || j?.error?.message || ''));
      const txt = j?.choices?.[0]?.message?.content || '';
      const m = txt.match(/\{[\s\S]*\}/); const o = m ? JSON.parse(m[0]) : {};
      return { ok: true, ms: Date.now() - t0, out: o };
    } catch (e) { if (a === retry) return { ok: false, ms: Date.now() - t0, err: String(e.message).slice(0, 100) } }
  }
}

const file = path.join(OUT, MODEL.replace(/[\/:]/g, '_') + '.jsonl');
const done = new Set(); if (fs.existsSync(file)) for (const l of fs.readFileSync(file, 'utf8').split('\n')) { try { done.add(JSON.parse(l).id) } catch {} }
const todo = rows.filter(r => !done.has(r.id));
console.log(`题目 ${rows.length} | 待跑 ${todo.length} | ${MODEL}`);

let idx = 0, agree = 0, n = 0, okN = 0, sumMs = 0;
const t0 = Date.now();
const worker = async () => {
  while (idx < todo.length) {
    const q = todo[idx++];
    const r = await callOne(q);
    const mine = 'ABCD'[q.answerIndex];
    const pick = String(r.out?.pick || '').toUpperCase().slice(0, 1);
    const hit = r.ok && pick === mine;
    n++; if (hit) agree++; if (r.ok) { okN++; sumMs += r.ms }
    fs.appendFileSync(file, JSON.stringify({ id: q.id, answerIndex: q.answerIndex, mine, pick, conf: r.out?.conf, why: r.out?.why, ms: r.ms, ok: r.ok, err: r.err || '', ch: q.chapter, sub: q.sub }) + '\n');
  }
};
await Promise.all(Array.from({ length: Math.min(CONC, todo.length || 1) }, worker));
console.log(`完成 ${n} | 成功 ${okN} | 平均 ${(sumMs / Math.max(1, okN)).toFixed(0)}ms | 与我们答案一致 ${agree}/${n} (${(agree / Math.max(1, n) * 100).toFixed(0)}%) | 用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
