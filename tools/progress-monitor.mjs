import fs from 'node:fs';
import path from 'node:path';

const dir = 'report/llm-audit/pool-wb';
const file = path.join(dir, 'workbuddy_hy4flash-free.jsonl');
const log = path.join(dir, 'progress.log');
const TOTAL = 17453;

function tick() {
  let total = 0, fail = 0, rate429 = 0;
  const done = new Set();
  if (fs.existsSync(file)) {
    for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!l.trim()) continue;
      try {
        const o = JSON.parse(l);
        total++;
        if (!o.ok) fail++;
        if (String(o.err || '').includes('429')) rate429++;
        done.add(String(o.id));
      } catch {}
    }
  }
  const pct = ((total / TOTAL) * 100).toFixed(1);
  const line = `[${new Date().toISOString()}] 已完成 ${total}/${TOTAL} (${pct}%) | 失败 ${fail} | 429 ${rate429} | 剩余 ${TOTAL - total}`;
  console.log(line);
  try { fs.appendFileSync(log, line + '\n'); } catch {}
}
tick();
setInterval(tick, 600000);
