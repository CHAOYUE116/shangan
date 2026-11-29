// 生成并行测试集（set-stuck 索引 1040–1059），与另一进程同时打网关
import fs from 'node:fs';
const all = JSON.parse(fs.readFileSync('report/llm-audit/set-stuck.json', 'utf8'));
const part = all.slice(1040, 1060);
fs.writeFileSync('report/llm-audit/set-par2.json', JSON.stringify(part));
console.log(`并行测试集：${part.length} 道`);
