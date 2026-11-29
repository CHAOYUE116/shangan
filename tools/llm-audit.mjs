import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const arg = (k, d = '') => { const i = process.argv.indexOf('--' + k); return i > 0 ? (process.argv[i + 1] ?? '') : d; };
const has = (k) => process.argv.includes('--' + k);

const KEY = fs.readFileSync(arg('key-file', '.sf-key'), 'utf8').trim();
const BASE = arg('base', 'https://api.siliconflow.cn/v1');
const MODELS = arg('models', 'Qwen/Qwen3-8B').split(',').map(s => s.trim()).filter(Boolean);
const LIMIT = Number(arg('limit', '12'));
const CONC = Number(arg('conc', '3'));
const OUT = arg('out', 'report/llm-audit');
const WHERE = arg('where', '') || (arg('where-file', '') && fs.existsSync(arg('where-file', '')) ? fs.readFileSync(arg('where-file', ''), 'utf8').trim() : '');
const DB = arg('db', 'app-assets/tiku_app.db');
fs.mkdirSync(OUT, { recursive: true });

const db = new DatabaseSync(DB, { readOnly: true });
const strip = (h) => String(h || '').replace(/<img[^>]*>/gi, '[图]').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

// 固定题集：--set <file> 时第一次生成并落盘，之后所有模型都跑同一批题。
// 之前的对比每次 ORDER BY RANDOM() 都是新题，模型之间的差值有抽样噪声。
const SET_FILE = arg('set', '');
const SEL = `SELECT q.questionId id, q.content, q.material, q.options, q.answer, q.analysis, q.chapter, q.type, p.subjectName sub, q.q_bad_reason why
  FROM questions q JOIN papers p ON p.id=q.paperId`;
const COLS = ['id', 'content', 'material', 'options', 'answer', 'analysis', 'chapter', 'type', 'sub', 'why'];

function fromSet(file) {
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = [];
  const stmt = db.prepare(`${SEL} WHERE q.questionId = ?`);
  for (const it of list) {
    const r = stmt.get(String(it.id));
    if (!r) continue;
    out.push({ ...r, label: it.label || 'pool' });
  }
  return out;
}

function pick() {
  if (SET_FILE && fs.existsSync(SET_FILE)) {
    const rows = fromSet(SET_FILE);
    console.log('题集复用', SET_FILE, '共', rows.length, '道');
    return rows;
  }
  const saveSet = (rows) => {
    if (!SET_FILE) return rows;
    fs.writeFileSync(SET_FILE, JSON.stringify(rows.map(r => ({ id: String(r.id), label: r.label })), null, 1));
    console.log('题集已固化到', SET_FILE);
    return rows;
  };
  if (WHERE) {
    const pool = db.prepare(`
      SELECT q.questionId id, q.content, q.material, q.options, q.answer, q.analysis, q.chapter, q.type, p.subjectName sub, q.q_bad_reason why
      FROM questions q JOIN papers p ON p.id=q.paperId
      WHERE COALESCE(q.q_bad,0)=0 AND q.type IN ('1','2','3') AND (${WHERE})
      ORDER BY RANDOM() LIMIT ?
    `).all(LIMIT);
    return pool.map(r => ({ ...r, label: 'pool' }));
  }
  const bad = db.prepare(`
    SELECT q.questionId id, q.content, q.material, q.options, q.answer, q.analysis, q.chapter, q.type, p.subjectName sub, q.q_bad_reason why
    FROM questions q JOIN papers p ON p.id=q.paperId
    WHERE COALESCE(q.q_bad,0)=1 AND (q.q_bad_reason LIKE '%资料分析%' OR q.q_bad_reason LIKE '%选项图%' OR q.q_bad_reason LIKE '%表格%' OR q.q_bad_reason LIKE '%材料没采到%')
      AND q.type IN ('1','2','3') AND LENGTH(COALESCE(q.content,''))>10
    ORDER BY RANDOM() LIMIT ?
  `).all(Math.ceil(LIMIT / 2));
  const good = db.prepare(`
    SELECT q.questionId id, q.content, q.material, q.options, q.answer, q.analysis, q.chapter, q.type, p.subjectName sub, '' why
    FROM questions q JOIN papers p ON p.id=q.paperId
    WHERE COALESCE(q.q_bad,0)=0 AND q.type='1' AND LENGTH(COALESCE(q.analysis,''))>120
      AND LENGTH(COALESCE(q.content,''))>20 AND LENGTH(COALESCE(q.material,''))<2
    ORDER BY RANDOM() LIMIT ?
  `).all(LIMIT - Math.ceil(LIMIT / 2));
  return saveSet([...bad.map(r => ({ ...r, label: 'bad' })), ...good.map(r => ({ ...r, label: 'good' }))]);
}

const NO_THINK = has('no-think');
const MAXTOK = Number(arg('maxtok', '400'));
const SYS = [
  '你是公务员考试题库的质检员。只输出一个 JSON 对象，不要任何多余文字。',
  '本库的题型约定（务必遵守，不要当成缺陷）：',
  '1) 判断题（题型 5、或答案是「正确/错误」的题）**没有 ABCD 选项是正常的**，选项为空不算缺陷，answerInOptions 一律给 true。',
  '2) 单选题（题型 1）应有 A-D 四个选项；多选题（题型 2/3）选项数量可多于 4 个；',
  '3) 判断题的「答案」字段可能是「正确/错误」或 A/B，都属正常。',
  '4) 只有题干/材料里出现「如图」「下表」「见图」但既无图片又无文字数据时，才算 complete=false。',
  '5) 解析偏短或有轻微错别字，但题干足以作答时，仍判 complete=true，可在 why 里提示。',
].join('\n') + (NO_THINK ? '\n/no_think' : '');

function user(q) {
  let opts = [];
  try { opts = JSON.parse(String(q.options || '[]')); } catch {}
  return `判断下面这道题能不能正常做。已知分类：${q.chapter}；题型：${q.type}。
【题干】${cut(strip(q.content), 700)}
【材料】${cut(strip(q.material), 900) || '(无)'}
【选项】${opts.map((o, i) => 'ABCDE'[i] + '. ' + cut(strip(o), 120)).join(' | ') || '(无)'}
【答案】${strip(q.answer) || '(无)'}
【解析】${cut(strip(q.analysis), 700) || '(无)'}
严格输出 JSON：
{"complete":题干与材料是否足以作答, "optionsOk":选项是否完整非占位, "answerInOptions":答案是否落在选项内, "analysisSupports":解析是否支持该答案, "ocrTrash":是否有公式/数字被吞或乱码, "suggestCategory":"资料分析|言语理解与表达|判断推理|数量关系|常识判断|政治理论|其他", "conf":0到1的小数, "why":"20字内理由"}`;
}

// Ollama 的 OpenAI 兼容层不支持关思考，Qwen3.6 会把 token 全花在 reasoning 上，
// 表现为 content 为空 + finish_reason=length。走原生 /api/chat 才能 think:false。
const NATIVE = has('native') || /:11434/.test(BASE);
const API_ROOT = BASE.replace(/\/v1\/?$/, '');

async function callOne(model, q, retry = 2) {
  const body = {
    model,
    messages: [{ role: 'system', content: SYS }, { role: 'user', content: user(q) }],
    temperature: 0,
    max_tokens: MAXTOK,
    ...(has('no-json') ? {} : { response_format: { type: 'json_object' } }),
    ...(NO_THINK ? { chat_template_kwargs: { enable_thinking: false }, reasoning_effort: 'none' } : {}),
  };
  const nativeBody = {
    model,
    stream: false,
    think: false,
    options: { temperature: 0, num_predict: 600 },
    messages: [{ role: 'system', content: SYS }, { role: 'user', content: user(q) }],
  };
  for (let a = 0; a <= retry; a++) {
    const t0 = Date.now();
    try {
      if (NATIVE) {
        const r = await fetch(`${API_ROOT}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(nativeBody),
          signal: AbortSignal.timeout(180000),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(r.status + ' ' + (j?.error || ''));
        const txt = j?.message?.content || '';
        const m = txt.match(/\{[\s\S]*\}/);
        const o = m ? JSON.parse(m[0]) : {};
        return { ok: true, ms: Date.now() - t0, out: o, raw: txt.slice(0, 300) };
      }
      const r = await fetch(`${BASE}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180000),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(r.status + ' ' + (j?.message || j?.error?.message || ''));
      const ch = j?.choices?.[0] || {};
      const txt = ch?.message?.content || '';
      const m = txt.match(/\{[\s\S]*\}/);
      let o = {};
      try { o = m ? JSON.parse(m[0]) : {}; } catch { o = {}; }
      return {
        ok: true, ms: Date.now() - t0, out: o, raw: txt.slice(0, 300),
        fin: ch?.finish_reason || '', len: txt.length,
        rc: (ch?.message?.reasoning_content || '').length,
      };
    } catch (e) {
      if (a === retry) return { ok: false, ms: Date.now() - t0, err: String(e.message).slice(0, 120) };
      await new Promise(r => setTimeout(r, 1200 * (a + 1)));
    }
  }
}

const qs = pick();
console.log('题目', qs.length, '| bad', qs.filter(q => q.label === 'bad').length, '| good', qs.filter(q => q.label === 'good').length);

for (const model of MODELS) {
  const file = path.join(OUT, model.replace(/[\/:]/g, '_') + '.jsonl');
  const done = new Set();
  if (fs.existsSync(file)) for (const l of fs.readFileSync(file, 'utf8').split('\n')) { try { done.add(JSON.parse(l).id); } catch {} }
  const todo = qs.filter(q => !done.has(q.id));
  let idx = 0, okN = 0, badHit = 0, badN = 0, goodHit = 0, goodN = 0, sumMs = 0;
  const t0 = Date.now();
  const worker = async () => {
    while (idx < todo.length) {
      const q = todo[idx++];
      const r = await callOne(model, q);
      if (r.ok) { okN++; sumMs += r.ms; } else { console.log('  ✗', q.id, r.err); }
      const o = r.out || {};
      const judgeBad = o.complete === false || o.optionsOk === false || o.ocrTrash === true || o.answerInOptions === false;
      if (q.label === 'bad') { badN++; if (judgeBad) badHit++; }
      else if (q.label === 'good') { goodN++; if (!judgeBad) goodHit++; }
      else { badN++; if (judgeBad) badHit++; }
      fs.appendFileSync(file, JSON.stringify({ id: q.id, label: q.label, why: q.why, model, ms: r.ms, ok: r.ok, out: o, err: r.err || '', fin: r.fin || '', len: r.len ?? null, rc: r.rc ?? null }) + '\n');
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONC, todo.length || 1) }, worker));
  const acc = (badHit + goodHit) / Math.max(1, badN + goodN);
  console.log(`${model} | 调用成功 ${okN} | 平均 ${(sumMs / Math.max(1, okN)).toFixed(0)}ms | 坏题命中 ${badHit}/${badN} | 好题放行 ${goodHit}/${goodN} | 综合准确 ${(acc * 100).toFixed(0)}% | 用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
