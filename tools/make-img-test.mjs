import fs from 'node:fs';
const recs = [
  // 6983 已知 content 含 <img>，complete=false 应判坏且 img=是
  { id: 6983, label: 'bad', model: 'workbuddy/hy4flash-free', ms: 100, ok: true, out: { complete: false, optionsOk: true, answerInOptions: true, analysisSupports: true, ocrTrash: false, why: '测试含图判定' } },
  // 一个不含图的判坏：ocrTrash=true
  { id: 23900, label: 'bad', model: 'workbuddy/hy4flash-free', ms: 100, ok: true, out: { complete: true, optionsOk: true, answerInOptions: true, analysisSupports: true, ocrTrash: true, why: '测试无图判定' } },
];
fs.writeFileSync('report/llm-audit/img-test.jsonl', recs.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
console.log('written', recs.length);
