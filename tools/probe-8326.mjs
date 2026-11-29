import fs from 'node:fs';

const root = process.env.USERPROFILE || 'C:\\Users\\admin';
const key = fs.readFileSync(root + '\\.dsh\\openai-gateway\\api-key', 'utf8').trim();
const bases = [
  'http://127.0.0.1:8326/v1',
  'http://127.0.0.1:8326',
];
for (const base of bases) {
  for (const model of ['hy4flash-free', 'workbuddy/hy4flash-free', 'deepseek-v4.1-flash-free']) {
    try {
      const r = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: '只回复两个字：可用' }], max_tokens: 16, temperature: 0 }),
        signal: AbortSignal.timeout(15000),
      });
      const text = await r.text();
      console.log(base, model, '=>', r.status, text.slice(0, 300));
    } catch (e) {
      console.log(base, model, '=> ERR', String(e.message).slice(0, 200));
    }
  }
}
