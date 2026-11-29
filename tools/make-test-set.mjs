import fs from 'node:fs';

const src = 'report/llm-audit/set-stuck.json';
const dst = 'report/llm-audit/set-3.json';
const list = JSON.parse(fs.readFileSync(src, 'utf8')).slice(0, 3);
fs.writeFileSync(dst, JSON.stringify(list, null, 1));
console.log('wrote', dst, list.length, 'items:', list.map(x => x.id).join(','));
