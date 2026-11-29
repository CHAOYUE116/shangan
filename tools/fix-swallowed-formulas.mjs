// 用粉笔原始数据修复「公式/分数被吞」的题：按 questionId 批量回查，把 content / options 里的 tex 图补回来
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { loadAccounts, Session } from './lib/fenbi.mjs';

const arg = (k, d = '') => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const has = k => process.argv.includes('--' + k);
const APPLY = has('apply');
const IDS_FILE = arg('ids', 'report/llm-audit/noimg-qty.json');
const LIMIT = Number(arg('limit', '0')) || 1e9;
const DB = arg('db', 'app-assets/tiku_app.db');
const DAY = new Date().toISOString().slice(0, 10).replace(/-/g, '');

const norm = h => String(h || '')
  .replace(/(?:https?:)?\/\/fb\.fbstatic\.cn\/api\/planet\/accessories\/formulas\?latex=/g, 'https://fb.fenbike.cn/api/planet/accessories/formulas?latex=')
  .replace(/(?:https?:)?\/\/fb\.fenbike\.cn\/api\/planet\/accessories\/formulas\?latex=/g, 'https://fb.fenbike.cn/api/planet/accessories/formulas?latex=');
const countImg = h => [...String(h || '').matchAll(/<img\b/gi)].length;

const ids = [...new Set(JSON.parse(fs.readFileSync(IDS_FILE, 'utf8')))].slice(0, LIMIT);
console.log('目标题', ids.length, '| apply =', APPLY);

const tiku = new DatabaseSync(DB);
const sel = tiku.prepare('SELECT id, questionId, content, contentHtml, options, optionType FROM questions WHERE questionId = ?');
const upd = tiku.prepare('UPDATE questions SET content = ?, contentHtml = ?, options = ? WHERE questionId = ?');

const accounts = loadAccounts(process.cwd());
const sess = new Session(accounts, { log: () => {} });
const Q = 'app=web&kav=131&av=134&hav=128&gav=2&apcid=0&deviceId=';
const courseOf = id => (String(id).length >= 8 ? 'xingce' : 'syzc');

const stats = { fetched: 0, missing: 0, contentFixed: 0, optionsFixed: 0, noGain: 0, skipped: 0 };
const log = [];
const BATCH = 50;
for (let i = 0; i < ids.length; i += BATCH) {
  const chunk = ids.slice(i, i + BATCH);
  let arr = [];
  for (const course of ['syzc', 'xingce', 'sydw', 'zhyynl']) {
    const url = `https://tiku.fenbi.com/api/${course}/questions?ids=${chunk.join(',')}&${Q}`;
    const r = await sess.fetch(url);
    const t = await r.text();
    let j = null; try { j = JSON.parse(t); } catch {}
    const list = (Array.isArray(j) ? j : (j?.data || [])).filter(Boolean);
    if (list.length) arr = arr.concat(list);
    if (new Set(arr.map(x => Number(x.id))).size >= chunk.length) break;
  }
  stats.fetched += arr.length;
  for (const id of chunk) {
    const q = arr.find(x => Number(x.id) === Number(id));
    const ours = sel.get(id);
    if (!ours) { stats.skipped++; continue; }
    if (!q) { stats.missing++; continue; }
    const theirContent = norm(q.content || '');
    const theirOpts = (q.accessories?.[0]?.options || []).map(norm);
    const ourImg = countImg(ours.content) + countImg(ours.options);
    const theirImg = countImg(theirContent) + countImg(theirOpts.join(''));
    const plain = h => String(h || '').replace(/<[^>]+>/g, '').replace(/\s+/g, '');
    const ourOptsArr = (() => { try { return JSON.parse(ours.options || '[]'); } catch { return []; } })();
    const ourPlaceholder = /\[图\]/.test(String(ours.options) + String(ours.content)) || /\[图\]/.test(String(ours.contentHtml));
    const theirPlaceholder = /\[图\]/.test(theirOpts.join('') + theirContent);
    const optGain = theirOpts.length >= 2 && (!ourPlaceholder || !theirPlaceholder) && theirOpts.join('').length > ourOptsArr.join('').length * 0.5;
    const contentGain = countImg(theirContent) > countImg(ours.content)
      || plain(theirContent).length > plain(ours.content).length + 20
      || (ourPlaceholder && !theirPlaceholder);
    if (!contentGain && !optGain) { stats.noGain++; continue; }
    const nextContent = contentGain ? theirContent : ours.content;
    const nextOpts = optGain ? JSON.stringify(theirOpts) : ours.options;
    const rec = { id, ourImg, theirImg, contentLen: String(nextContent).length, optN: theirOpts.length };
    log.push(rec);
    if (nextContent !== ours.content) stats.contentFixed++;
    if (nextOpts !== ours.options) stats.optionsFixed++;
    if (APPLY) {
      tiku.exec('BEGIN');
      try { upd.run(nextContent, nextContent, nextOpts, id); tiku.exec('COMMIT'); }
      catch (e) { tiku.exec('ROLLBACK'); console.log('  ✗', id, e.message); }
    }
  }
  console.log(`  … ${Math.min(i + BATCH, ids.length)} / ${ids.length}  补题干 ${stats.contentFixed} 补选项 ${stats.optionsFixed} 无新增 ${stats.noGain} 已下架 ${stats.missing}`);
}

fs.writeFileSync(`report/fix-formulas-${DAY}.json`, JSON.stringify({ apply: APPLY, ids: ids.length, stats, log }, null, 1), 'utf8');
console.log(JSON.stringify(stats));
