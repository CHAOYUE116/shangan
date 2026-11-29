import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const arg = (k, d = '') => { const i = process.argv.indexOf('--' + k); return i > 0 ? (process.argv[i + 1] ?? '') : d; };
const JSONL = arg('jsonl', 'report/llm-audit/pool-wb/workbuddy_hy4flash-free.jsonl');
const OUT = arg('out', 'report/llm-review-pool2.md');
const DBF = arg('db', 'app-assets/tiku_app.db');

const db = new DatabaseSync(DBF, { readOnly: true });
const hasImg = (v) => /<img[\s>]/i.test(String(v ?? ''));

// 读取题库元信息（chapter / img）
const meta = new Map();
for (const r of db.prepare('SELECT questionId, chapter FROM questions').all()) {
  meta.set(String(r.questionId), { chapter: r.chapter || '(未分类)' });
}
const imgStmt = db.prepare('SELECT content, contentHtml, material, options, optionsHtml, analysis, analysisHtml FROM questions WHERE questionId=?');

// 读 jsonl，筛判坏
const bad = [];
const undecided = []; // ok=true 但模型没给出判定（out 为空 / len=0）
let total = 0, okN = 0, failN = 0, badN = 0;
for (const l of fs.readFileSync(JSONL, 'utf8').split('\n')) {
  if (!l.trim()) continue;
  let o; try { o = JSON.parse(l); } catch { continue; }
  total++;
  if (!o.ok) { failN++; continue; }
  okN++;
  const r = o.out || {};
  const keys = Object.keys(r);
  // 空输出：没有任何判定字段，或正文长度为 0
  if (keys.length === 0 || o.len === 0) {
    const id = String(o.id);
    const q = imgStmt.get(id);
    const img = q ? Object.values(q).some(hasImg) : false;
    const chapter = meta.get(id)?.chapter || '(未找到题目)';
    undecided.push({ id, chapter, img, ms: o.ms, rc: o.rc ?? null });
    continue;
  }
  const judgeBad = r.complete === false || r.optionsOk === false || r.answerInOptions === false || r.ocrTrash === true;
  if (!judgeBad) continue;
  badN++;
  const id = String(o.id);
  let img = false;
  const q = imgStmt.get(id);
  if (q) img = Object.values(q).some(hasImg);
  const chapter = meta.get(id)?.chapter || '(未找到题目)';
  bad.push({ id, chapter, why: String(r.why ?? o.why ?? '').trim() || '(无理由)', img });
}

// 按章节分组
const groups = new Map();
for (const b of bad) {
  if (!groups.has(b.chapter)) groups.set(b.chapter, []);
  groups.get(b.chapter).push(b);
}
const chapters = [...groups.keys()].sort((a, b) => a.localeCompare(b, 'zh'));

const lines = [];
lines.push('# 可疑题 LLM 质检报告（判坏清单）');
lines.push('');
lines.push(`- 质检模型：workbuddy/hy4flash-free`);
lines.push(`- JSONL 记录：${total} 条（调用成功 ${okN}，失败 ${failN}）`);
lines.push(`- 判定为坏题：${badN} 条，分布于 ${chapters.length} 个章节`);
lines.push(`- 空输出待复核：${undecided.length} 条（模型未给出判定字段，不计入判坏，单列于文末）`);
lines.push(`- 判坏条件：complete=false 或 optionsOk=false 或 answerInOptions=false 或 ocrTrash=true`);
lines.push(`- 生成时间：${new Date().toISOString()}`);
lines.push('');
for (const ch of chapters) {
  const items = groups.get(ch);
  lines.push(`## ${ch}（${items.length} 条）`);
  lines.push('');
  lines.push('| questionId | 是否有 `<img>` | 模型判定理由（out.why） |');
  lines.push('|---|:---:|---|');
  for (const b of items) {
    const why = b.why.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| ${b.id} | ${b.img ? '是' : '否'} | ${why} |`);
  }
  lines.push('');
}
if (undecided.length) {
  lines.push('## ⚠️ 空输出待复核（模型未给出判定）');
  lines.push('');
  lines.push('| questionId | 章节 | 是否有 `<img>` | 耗时(ms) | reasoning tokens |');
  lines.push('|---' + '|---|:---:|---:|---:|');
  for (const u of undecided) {
    lines.push(`| ${u.id} | ${u.chapter} | ${u.img ? '是' : '否'} | ${u.ms ?? ''} | ${u.rc ?? ''} |`);
  }
  lines.push('');
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, lines.join('\n'), 'utf8');
console.log(`报告已生成 ${OUT}：${badN} 条判坏，${chapters.length} 个章节`);
