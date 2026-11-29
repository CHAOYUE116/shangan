#!/usr/bin/env node
// 华图扫描结果体检：与粉笔库分开统计 + 题干指纹去重
// 用法：node tools/analyze-huatu.mjs [--huatu app-assets/huatu.db] [--fenbi app-assets/tiku_app.db]
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const arg = (k, d) => {
  const i = process.argv.indexOf('--' + k);
  return i > 0 ? process.argv[i + 1] : d;
};
const H = path.resolve(ROOT, arg('huatu', 'app-assets/huatu.db'));
const F = path.resolve(ROOT, arg('fenbi', 'app-assets/tiku_app.db'));

const norm = (h) =>
  String(h || '')
    .replace(/<img[^>]*>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（）()【】\[\]「」“”‘’"'，。、；：？！,.;:?!/\\—\-]/g, '');
const key = (h) => norm(h).slice(0, 30);

const hb = new DatabaseSync(H, { readOnly: true });
const fb = new DatabaseSync(F, { readOnly: true });

const total = hb.prepare('SELECT COUNT(*) c FROM huatu_questions').get().c;
const withAn = hb.prepare("SELECT COUNT(*) c FROM huatu_questions WHERE LENGTH(TRIM(analysis)) > 30").get().c;
const withPt = hb.prepare("SELECT COUNT(*) c FROM huatu_questions WHERE points <> ''").get().c;
const withMat = hb.prepare("SELECT COUNT(*) c FROM huatu_questions WHERE material IS NOT NULL AND material <> ''").get().c;
console.log(`华图总题：${total}`);
console.log(`  有解析：${withAn} (${((100 * withAn) / total).toFixed(1)}%)  有考点：${withPt} (${((100 * withPt) / total).toFixed(1)}%)  带材料：${withMat}`);

const sy = hb.prepare("SELECT COUNT(*) c FROM huatu_questions WHERE source LIKE '%事业单位%'").get().c;
const gwy = hb.prepare("SELECT COUNT(*) c FROM huatu_questions WHERE source LIKE '%公务员%' OR source LIKE '%省考%' OR source LIKE '%国考%'").get().c;
console.log(`  来源含「事业单位」：${sy}   含公务员/省考/国考：${gwy}`);

const byYear = hb.prepare("SELECT year, COUNT(*) c FROM huatu_questions WHERE year BETWEEN 2015 AND 2027 GROUP BY year ORDER BY year DESC LIMIT 12").all();
console.log('  年份：' + byYear.map((r) => `${r.year}:${r.c}`).join('  '));

const byType = hb.prepare("SELECT teach_type, COUNT(*) c FROM huatu_questions GROUP BY teach_type ORDER BY c DESC LIMIT 6").all();
console.log('  题型：' + byType.map((r) => `${r.teach_type || '(空)'}:${r.c}`).join('  '));

const topSrc = hb.prepare("SELECT source, COUNT(*) c FROM huatu_questions WHERE source <> '' GROUP BY source ORDER BY c DESC LIMIT 8").all();
console.log('  来源 Top8：');
for (const r of topSrc) console.log(`    ${r.c}  ${r.source.slice(0, 46)}`);

const mine = new Set();
for (const r of fb.prepare('SELECT contentHtml, content FROM questions').all()) {
  const k = key(r.contentHtml || r.content);
  if (k.length >= 8) mine.add(k);
}
let dup = 0; let fresh = 0;
const seen = new Set();
for (const r of hb.prepare('SELECT id, stem FROM huatu_questions').iterate()) {
  const k = key(r.stem);
  if (k.length < 8) continue;
  if (seen.has(k)) continue;
  seen.add(k);
  if (mine.has(k)) dup++; else fresh++;
}
console.log(`  与粉笔去重：重复 ${dup}，新增 ${fresh}（华图唯一 ${seen.size}）`);
hb.close(); fb.close();
