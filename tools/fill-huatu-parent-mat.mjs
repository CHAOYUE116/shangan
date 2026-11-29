/**
 * 华图「资料分析材料没采到」回填：材料在父题（type=105）上，父题 id 与子题同段相邻。
 * 用法：node tools/fill-huatu-parent-mat.mjs [--apply] [--limit 200] [--db path]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const has = (k) => process.argv.includes('--' + k);
const APPLY = has('apply');
const LIMIT = Number(arg('limit', '400'));
const DB = arg('db', 'app-assets/tiku_app.db');
const IMGDB = 'app-assets/images.db';
const KEY = fs.readFileSync('D:/Projects/上岸APP/research/huatu-token.txt', 'utf8').trim();
const H = { 'content-type': 'application/json', token: KEY, terminal: '3' };
const DAY = new Date().toISOString().slice(0, 10).replace(/-/g, '');

const db = new DatabaseSync(DB, { readOnly: !APPLY });
const imgDb = new DatabaseSync(IMGDB);
const sel = db.prepare(`
  SELECT DISTINCT questionId AS id, chapter, COALESCE(LENGTH(material),0) ml, q_bad_reason AS r
  FROM questions
  WHERE source='huatu' AND COALESCE(q_bad,0)=1
    AND (q_bad_reason LIKE '%材料%' OR q_bad_reason LIKE '%材料没采到%')
  ORDER BY RANDOM() LIMIT ?
`).all(LIMIT);

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 23);
const strip = (s) => String(s || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();

async function fetchQ(ids) {
  const url = `https://ns.huatu.com/q/v4/questions?ids=${ids.join(',')}&terminal=3&appType=2`;
  const r = await fetch(url, { headers: H });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const d = j.data || {};
  return [...(d.singleQuestions || []), ...(d.compositeQuestions || [])];
}

const IMG_RE = /<img[^>]+src="([^"]+)"/gi;
async function inlineImages(html) {
  const urls = [...String(html).matchAll(IMG_RE)].map((m) => m[1]).filter((u) => /^https?:/i.test(u));
  let out = html, got = 0;
  for (const u of urls) {
    const key = 'h' + sha(u);
    const hit = imgDb.prepare('SELECT key FROM images WHERE key=?').get(key);
    if (!hit) {
      try {
        const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
        if (!r.ok) continue;
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 200) continue;
        const mime = r.headers.get('content-type') || 'image/png';
        imgDb.prepare('INSERT OR REPLACE INTO images(key,mime,blob) VALUES(?,?,?)').run(key, mime, buf);
        got++;
      } catch { continue; }
    }
    out = out.split(u).join(`https://fb.fenbike.cn/api/planet/accessories/formulas?latex=${key}`);
  }
  return { html: out, imgs: got, keys: urls.length };
}

const log = { day: DAY, dry: !APPLY, total: sel.length, filled: 0, noParent: 0, cleared: 0, imgs: 0, rows: [] };
for (const row of sel) {
  const win = [];
  for (let d = -8; d <= 4; d++) win.push(Number(row.id) + d);
  let list = [];
  try { list = await fetchQ(win); } catch (e) { log.rows.push({ id: row.id, err: String(e.message || e) }); continue; }
  const me = list.find((q) => String(q.id) === String(row.id));
  const parents = list.filter((q) => Number(q.type) === 105 && strip(q.material).length >= 20);
  const best = parents.sort((a, b) => strip(b.material).length - strip(a.material).length)[0];
  if (!best) { log.noParent++; log.rows.push({ id: row.id, parent: null }); continue; }
  const { html, imgs, keys } = await inlineImages(String(best.material));
  const textLen = strip(html).length;
  log.imgs += imgs;
  log.rows.push({ id: row.id, parent: best.id, ml: row.ml, newLen: textLen, keys, imgs });
  if (APPLY && textLen >= 20) {
    db.prepare('UPDATE questions SET material=? WHERE questionId=? AND source=?')
      .run(html, row.id, 'huatu');
    log.filled++;
  }
}
if (APPLY) db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
console.log(JSON.stringify({ ...log, rows: log.rows.slice(0, 20) }, null, 1));
fs.mkdirSync('report', { recursive: true });
fs.writeFileSync(path.join('report', `fill-huatu-mat-${DAY}.json`), JSON.stringify(log, null, 1));
