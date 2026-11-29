// 把 set-stuck.json 按题序切成 N 个不相交分片，供多进程并行质检。
// 分片文件名含 "set-stuck" 子串，便于既有定时任务的进程存活检查匹配。
import fs from 'node:fs';
const SET = 'report/llm-audit/set-stuck.json';
const N = 4;
const all = JSON.parse(fs.readFileSync(SET, 'utf8'));
const size = Math.ceil(all.length / N);
for (let i = 0; i < N; i++) {
  const part = all.slice(i * size, (i + 1) * size);
  const out = `report/llm-audit/set-stuck-shard-${i}.json`;
  fs.writeFileSync(out, JSON.stringify(part));
  console.log(`${out}: ${part.length} 道 (索引 ${i * size}–${i * size + part.length - 1})`);
}
console.log(`总计 ${all.length} 道，切成 ${N} 片`);
