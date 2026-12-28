#!/usr/bin/env node
/**
 * tools/backfill-from-api.mjs — 把 fenbi-solutions-api 抓到的解析按 paperId 精确回填
 *
 * 对齐策略：在同卷内匹配归一化题干前 60 字，跳过两侧有重名的题目。
 * 写入前用 SQLite 在线备份并自检，在同一事务中只填入仍为空的列。
 *
 * 只填空值，不覆盖已有解析。
 *
 * 用法：node tools/backfill-from-api.mjs [--apply] [--course syzc] [--limit 50]
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync,backup } from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {parseArgs} from 'node:util';
import { fileURLToPath } from 'node:url';

/** 富文本 → 纯文本（与 fenbi-solutions-api.mjs 里的实现保持一致，这里内联避免 import 触发那边的浏览器启动） */
function richToText(raw) {
  if (!raw) return '';
  let node = raw;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s.startsWith('{') && !s.startsWith('[')) return s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    try { node = JSON.parse(s); } catch { return s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }
  }
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.name === 'txt' && typeof n.value === 'string') { out.push(n.value); return; }
    if (n.name === 'img') { out.push('[图]'); return; }
    if (Array.isArray(n.children)) n.children.forEach(walk);
    if (['p', 'div', 'li', 'tr', 'br'].includes(n.name)) out.push('\n');
  };
  walk(node);
  return out.join('').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SOLUTIONS = path.resolve(ROOT, '..', 'research', 'fenbi-solutions');

const {values:args}=parseArgs({options:{
  apply:{type:'boolean'},course:{type:'string'},limit:{type:'string'},dry:{type:'boolean'},
}});
if(args.dry && args.apply)throw Error('不能同时指定 --dry 与 --apply');
const APPLY=!!args.apply,ONLY=args.course,LIMIT=Number(args.limit??99999);
if((ONLY!=null && !/^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/.test(ONLY)) || !Number.isSafeInteger(LIMIT) || LIMIT<0)throw Error('课程或题量参数无效');

/** 严格模式：题干前 60 字归一化必须完全相等，否则不写（宁可少填，不可错填）
 */
const strictHead = (s) => String(s || '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/\[图\]/g, '')
  .replace(/[\s\u3000\u00a0]+/g, '')
  .replace(/[\uFF3F_]+/g, '')
  .replace(/（[\s\u3000]*）/g, '')
  .replace(/[，。、；：？！“”‘’（）()《》〈〉·\-—…\[\]【】]/g, '')
  .replace(/^\d+[、.]/, '')
  .slice(0, 60);

const file=path.resolve(ROOT,'tiku.db');
if(!fs.lstatSync(file).isFile())throw Error('需要本项目的 tiku.db');
const db = new DatabaseSync(file,{readOnly:!APPLY});
const revision=()=>db.prepare('PRAGMA data_version').get().data_version;
const original=revision();
const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
let total = { papers: 0, filled: 0, noAnswer: 0, unmatched: 0, already: 0 };
const courses = ONLY ? [ONLY] : fs.readdirSync(SOLUTIONS).filter((d) => fs.statSync(path.join(SOLUTIONS, d)).isDirectory());

const pending=new Map();
const pick = db.prepare('SELECT id, questionId, content, analysis FROM questions WHERE paperId = ? ORDER BY id');

for (const course of courses) {
  const dir = path.join(SOLUTIONS, course);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.includes('.meta.') && !f.includes('.side.')).slice(0, LIMIT);
  let c = { papers: 0, filled: 0, noAnswer: 0, unmatched: 0, already: 0 };
  for (const f of files) {
    let rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    const pid = rec.paperId || Number(f.replace('.json', ''));
    const sols = Array.isArray(rec.solutions)?rec.solutions:[];
    if (!sols.length) continue;
    const rows = pick.all(pid);
    if (!rows.length) continue;
    c.papers += 1;

    const byHead = new Map();
    const solTexts = sols.map((s) => ({ head: strictHead(richToText(s.content)), text: richToText(s.solution), raw: s }));
    solTexts.forEach((s,i)=>{if(s.head)byHead.set(s.head,byHead.has(s.head)?null:i);});
    const counts=new Map();
    for(const row of rows){const head=strictHead(row.content);counts.set(head,(counts.get(head)||0)+1);}

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.analysis && String(r.analysis).trim()) { c.already += 1; continue; }
      const head = strictHead(r.content);
      if (head.length < 12) { c.unmatched += 1; continue; }   // 题干太短/为空，无法可靠对齐
      const idx=byHead.get(head);
      const s=counts.get(head)===1 && idx!=null?solTexts[idx]:null;
      if (!s) { const idx = byHead.get(head); if (idx != null) s = solTexts[idx]; }
      if (!s) { c.unmatched += 1; continue; }
      if (!s.text) { c.noAnswer += 1; continue; }
      if(pending.has(r.id)){
        if(pending.get(r.id)!==s.text)throw Error('多个来源对同一题给出不同解析，请先核对文件');
        continue;
      }
      pending.set(r.id,s.text);
      c.filled += 1;
    }
  }
  console.log(`${course}: 卷 ${c.papers} / 回填 ${c.filled} / 已有 ${c.already} / 无解析文本 ${c.noAnswer} / 对不上 ${c.unmatched}`);
  for (const k of Object.keys(total)) total[k] += c[k];
}

try{
  if(APPLY && pending.size){
    const bak=path.join(ROOT,'tiku.db.bak-analysis-'+stamp+'-'+randomUUID());
    await backup(db,bak);
    const check=new DatabaseSync(bak,{readOnly:true});
    try{
      if(check.prepare('PRAGMA quick_check(1)').get().quick_check!=='ok' ||
        check.prepare('SELECT COUNT(*) n FROM questions').get().n!==db.prepare('SELECT COUNT(*) n FROM questions').get().n)
        throw Error('备份自检失败，中止写入');
    }finally{check.close();}
    console.log('已验证备份',path.basename(bak));
    db.exec('BEGIN IMMEDIATE');
    try{
      if(revision()!==original)throw Error('题库已被其他程序修改，请重新运行');
      const upd=db.prepare("UPDATE questions SET analysis=? WHERE id=? AND TRIM(COALESCE(analysis,''))=''");
      for(const [id,text] of pending)if(upd.run(text,id).changes!==1)throw Error('候选题目已变化，回滚');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
}finally{db.close();}
console.log(`\n${APPLY ? '已写入' : 'dry run'}  合计：卷 ${total.papers} / 回填 ${total.filled} / 已有 ${total.already} / 无解析 ${total.noAnswer} / 对不上 ${total.unmatched}`);
