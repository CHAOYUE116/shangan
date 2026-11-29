#!/usr/bin/env node
// 扫华图题库 id 空间，落独立表 huatu_questions（与粉笔数据完全分开）
// 用法：node tools/sweep-huatu.mjs --from 41000000 --to 43000000 [--conc 5] [--db app-assets/tiku_app.db]
// 断点：report/huatu-sweep.json
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const arg = (k, d) => {
  const i = process.argv.indexOf('--' + k);
  return i > 0 ? process.argv[i + 1] : d;
};

const FROM = Number(arg('from', 41000000));
const TO = Number(arg('to', 43000000));
const CONC = Number(arg('conc', 5));
const DB = path.resolve(ROOT, arg('db', 'app-assets/tiku_app.db'));
const STATE = path.resolve(ROOT, 'report/huatu-sweep.json');
const TOKEN_FILE = 'D:/Projects/上岸APP/research/huatu-token.txt';
const CDP = 'http://127.0.0.1:9334/json/list';

fs.mkdirSync(path.dirname(STATE), { recursive: true });

let token = fs.existsSync(TOKEN_FILE) ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '';

async function refreshToken() {
  try {
    const list = await (await fetch(CDP)).json();
    const page = list.find((p) => p.type === 'page' && /huatu/.test(p.url));
    if (!page) throw new Error('no huatu page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    const ck = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('cdp timeout')), 15000);
      ws.addEventListener('message', (e) => {
        const m = JSON.parse(e.data);
        if (m.id === 1) { clearTimeout(t); resolve(m.result?.cookies || []); }
      });
      ws.send(JSON.stringify({ id: 1, method: 'Network.getAllCookies' }));
    });
    ws.close();
    const hit = ck.find((c) => c.name === 'ht_token');
    if (hit && hit.value) {
      token = hit.value;
      fs.writeFileSync(TOKEN_FILE, token, 'utf8');
      return true;
    }
  } catch (e) {
    console.error('refreshToken failed:', e.message);
  }
  return false;
}

const db = new DatabaseSync(DB);
db.exec('PRAGMA busy_timeout = 60000');
db.exec('PRAGMA journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS huatu_questions (
  id INTEGER PRIMARY KEY,
  stem TEXT, choices TEXT, answer INTEGER, analysis TEXT,
  points TEXT, source TEXT, year INTEGER, area INTEGER, subject INTEGER,
  teach_type TEXT, difficult REAL, material TEXT, raw TEXT, fetched_at INTEGER
)`);

const state = fs.existsSync(STATE)
  ? JSON.parse(fs.readFileSync(STATE, 'utf8').replace(/^\uFEFF/, ''))
  : { scanned: 0, hits: 0, firstAt: Date.now(), lastAt: 0, ranges: [] };

const ins = db.prepare(`INSERT OR REPLACE INTO huatu_questions
  (id, stem, choices, answer, analysis, points, source, year, area, subject, teach_type, difficult, material, raw, fetched_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
const ptsOf = (q) => {
  const arr = q.displayPointNameList || [];
  return arr.map((x) => x.fallPointName || x.pointName).filter(Boolean).join('|');
};

let stop = false;
process.on('SIGINT', () => { stop = true; console.log('\n收到中断，保存断点…'); });

async function fetchBatch(base) {
  const ids = Array.from({ length: 100 }, (_, i) => base + i).join(',');
  const url = `https://ns.huatu.com/q/v4/questions?ids=${ids}&terminal=3&appType=2`;
  const headers = {
    token, terminal: '3', appType: '2',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
    Referer: 'https://v.huatu.com/', Origin: 'https://v.huatu.com',
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
      if (r.status === 401 || r.status === 403) { await refreshToken(); continue; }
      if (!r.ok) throw new Error('http ' + r.status);
      const j = await r.json();
      const list = [...(j.data?.singleQuestions || []), ...(j.data?.compositeQuestions || [])];
      return list;
    } catch (e) {
      if (attempt === 2) return [];
      await new Promise((r2) => setTimeout(r2, 800 * (attempt + 1)));
    }
  }
  return [];
}

async function main() {
  let next = state.next && state.next >= FROM ? state.next : FROM;
  console.log(`扫 ${FROM} → ${TO}，从 ${next} 开始，并发 ${CONC}`);
  let done = 0; let hits = 0;
  let chain = Promise.resolve();
  const queue = [];
  const worker = async () => {
    while (!stop) {
      const base = queue.shift();
      if (base === undefined) { await new Promise((r) => setTimeout(r, 120)); if (!queue.length) return; continue; }
      const list = await fetchBatch(base);
      done += 100;
      state.scanned += 100;
      if (list.length) {
        db.exec('BEGIN');
        const now = Date.now();
        for (const q of list) {
          try {
            ins.run(q.id, q.stem || '', JSON.stringify(q.choices || {}), Number(q.answer ?? -1),
              q.analysis || '', ptsOf(q), q.from || '', Number(q.year || 0), Number(q.area || 0),
              Number(q.subject || 0), q.teachType || '', Number(q.difficult || 0),
              q.material || '', JSON.stringify(q), now);
          } catch (e) { /* 单题异常不中断 */ }
        }
        db.exec('COMMIT');
        hits += list.length;
        state.hits += list.length;
      }
      state.next = base + 100;
      if (state.scanned % 5000 === 0) {
        state.lastAt = Date.now();
        fs.writeFileSync(STATE, JSON.stringify(state));
        console.log(`[${new Date().toLocaleTimeString()}] 已扫 ${state.scanned} 个 id，入库 ${state.hits} 题，游标 ${state.next}`);
      }
    }
  };
  const workers = Array.from({ length: CONC }, () => worker());
  const feeder = (async () => {
    while (next < TO && !stop) {
      while (queue.length > CONC * 4) await new Promise((r) => setTimeout(r, 50));
      queue.push(next); next += 100;
    }
  })();
  await Promise.all([feeder, ...workers]);
  state.lastAt = Date.now();
  state.ranges.push({ from: FROM, to: state.next, at: Date.now() });
  fs.writeFileSync(STATE, JSON.stringify(state));
  const n = db.prepare('SELECT COUNT(*) c FROM huatu_questions').get().c;
  console.log(`结束：本次扫 ${done} 个 id，命中 ${hits} 题；表内共 ${n} 题；游标 ${state.next}`);
  db.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
