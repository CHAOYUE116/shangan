/**
 * 生成 public/next/qc-counts.json —— 分类/章节题量的预计算结果。
 *
 * 为什么需要：`/api/chapters` 要按 category/sub 统计题量，SQL 是
 * `question_categories JOIN questions JOIN papers`（9 万行 × 回表），
 * 手机上实测 13–103 秒。这些数字只跟题库版本有关、跟用户无关，
 * 所以在构建时算好、随 Web 资源一起发出去，运行时直接读，不再查库。
 *
 * 用法：node tools/build-qc-counts.mjs [--db app-assets/tiku_app.db]
 */
import {buildChapterIndex} from '../public/lib/chapter-index.js';
import {buildCatalog, CATALOG_SCHEMA, unpack} from '../public/lib/catalog.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = (k, d) => {
  const i = process.argv.indexOf('--' + k);
  return i > 0 ? process.argv[i + 1] : d;
};
const dbPath = path.resolve(ROOT, arg('db', 'app-assets/tiku_app.db'));
const out = path.resolve(ROOT, arg('out', 'public/next/qc-counts.json'));

const db = new DatabaseSync(dbPath, { readOnly: true });
db.exec('PRAGMA query_only=ON; PRAGMA temp_store=MEMORY;');
const version=fs.readFileSync(path.resolve(ROOT,arg('version',path.join(path.dirname(dbPath),'db-version.txt'))),'utf8').trim().split(/\s+/)[0];
if(!version) throw Error('题库版本为空');
const reader={get:(s,...p)=>db.prepare(s).get(...p),all:(s,...p)=>db.prepare(s).all(...p)};
const figureFile=path.join(ROOT,'public/next/image-index.json');
const figures=fs.existsSync(figureFile)?JSON.parse(fs.readFileSync(figureFile)):null;
const blocked=figures?.version===version?figures.blocked||[]:[];
reader.blockedIds=new Set(blocked);
const catalog=buildCatalog(reader);
const out_data={schema:CATALOG_SCHEMA,version,blocked,db:path.basename(dbPath),catalog,subjects:{}};
for(const [subject,counts] of Object.entries(catalog.subjects)) {
  const ids=new Set(unpack(catalog.available[subject]));
  const index=buildChapterIndex(reader,reader,subject,ids,catalog.units[subject]);
  const total=index.tree.reduce((sum,g)=>sum+g.subs.reduce((n,s)=>n+s.ids.length,0),0);
  if(total!==counts.questions) throw Error('章节与目录不一致 '+subject);
  out_data.subjects[subject]=index;
  console.log(subject, counts,'考点',index.kps.length);
}
db.close();
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(out_data));
const size = fs.statSync(out).size;
console.log(`✓ ${path.relative(ROOT, out)}  ${(size / 1024).toFixed(1)} KB`);
