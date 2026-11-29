// 生成 20 道并发测试题（取 set-stuck 中主任务尚未触及的第 1000–1019 道）
import fs from 'node:fs';
const SET = 'report/llm-audit/set-stuck.json';
const OUT = 'report/llm-audit/set-conc20.json';
const all = JSON.parse(fs.readFileSync(SET, 'utf8'));
const part = all.slice(1000, 1020);
fs.writeFileSync(OUT, JSON.stringify(part));
console.log(`测试集已生成 ${OUT}：${part.length} 道（源索引 1000–1019）`);
