#!/usr/bin/env node
/**
 * 生成题库增量包（题库热更新用）
 *
 *   node tools/build-tiku-delta.mjs --old <上一版 tiku_app.db> --new <新版 tiku_app.db> \
 *        --from <旧 dbVersion> --to <新 dbVersion> --out dist/release
 *
 * 输出：delta-<from>-<to>.json.gz
 *   { schema, from, to, generatedAt, papers:[...], questions:[...], deleted:{questions:[id]} }
 *
 * 设计取舍：
 *   - 按行对比而不是 sqldiff，因为 App 端只要「整行 INSERT OR REPLACE」就够，
 *     不需要处理 B 树页差异，也不依赖 SQLite 版本。
 *   - 只带「新增 + 内容有变化」的行；删除单独列 id 列表。
 *   - 解析回填是最高频的更新，所以 questions 的变化检测优先看 analysis/answer/contentHtml。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {compareVersion} from './lib/release-manifest.mjs';
import {checkSnapshot} from './lib/asset-files.mjs';

const argv = process.argv.slice(2);
const arg = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const OLD = arg('old');
const NEW = arg('new');
const FROM = arg('from', 'unknown');
const TO = arg('to', 'unknown');
const OUT = arg('out', 'dist/release');
// 必须以同一版打包库的分类索引为准，避免误读另一台机器的工程目录。
const ASSETS = arg('assets', NEW);
if (!OLD || !NEW) {
  console.error('用法: --old <旧版 db> --new <新版 db> [--from V] [--to V] [--out DIR]');
  process.exit(1);
}

const versionPattern=/^\d+(?:\.\d+){1,3}(?:-\d{8}-\d{4})?$/;
if(!versionPattern.test(FROM) || !versionPattern.test(TO) || compareVersion(TO,FROM)<=0)
  throw Error('需要真实且递增的增量起止版本');
for(const file of [OLD,NEW,ASSETS])checkSnapshot(file);
const open = (p) => new DatabaseSync(p, { readOnly: true });
const oldDb = open(OLD);
const newDb = open(NEW);

// 老客户端只会更新题、卷和分类。其他表、表结构或部分卷副本删除无法准确表示时，
// 停止生成本次增量，让发布工具使用完整题库，避免混合两个版本。
const unsupported = message => { throw Error(message + '，请使用完整题库'); };
const schemas = db => db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
const tables=schemas(newDb);
if (JSON.stringify(schemas(oldDb)) !== JSON.stringify(tables)) unsupported('新旧库结构不同');
const rowKey = row => crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex');
function tableKey(db,name) {
  const hash=crypto.createHash('sha256');
  if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) unsupported('表名未识别');
  for (const row of db.prepare('SELECT * FROM "' + name + '"').iterate()) hash.update(rowKey(row));
  return hash.digest('hex');
}
for(const {name} of tables) {
  if (['questions','papers','question_categories'].includes(name)) continue;
  if(tableKey(oldDb,name)!==tableKey(newDb,name)) unsupported(name+' 表内容已变化');
}
function diffTable(name) {
  const before = new Map(), added=[],changed=[], seen=new Set();
  const order = 'SELECT * FROM ' + name + ' ORDER BY id';
  for (const row of oldDb.prepare(order).iterate()) before.set(row.id,{key:rowKey(row), questionId:row.questionId});
  for (const row of newDb.prepare(order).iterate()) {
    const old=before.get(row.id);
    if (!old) added.push(row);
    else if (rowKey(row)!==old.key) changed.push(row);
    before.delete(row.id);
    if(name==='questions') seen.add(row.questionId);
  }
  if (name==='questions') {
    const deleted=new Set();
    for(const old of before.values()){
      if(seen.has(old.questionId)) unsupported('同一题号仅删除部分试卷副本');
      deleted.add(old.questionId);
    }
    return {added,changed,deleted:[...deleted]};
  }
  return {added,changed,deleted:[...before.keys()]};
}
const q=diffTable('questions'), p=diffTable('papers');
const targetHash=crypto.createHash('sha256');
for await (const chunk of fs.createReadStream(NEW)) targetHash.update(chunk);
const targetSha256=targetHash.digest('hex');
const qDeleted=q.deleted;
const categories=path.resolve(ASSETS)===path.resolve(NEW)?newDb:open(ASSETS);
const qc=categories.prepare('SELECT * FROM question_categories').all();
if (!qc.length) unsupported('新版缺少分类索引');
if (categories!==newDb) categories.close();
oldDb.close();newDb.close();

// v2 格式：NDJSON（一行一条），App 侧逐行 apply，内存占用与包大小无关。
// v1 的整块 JSON 在 85MB 这种体量上会让中低端机直接 OOM。
const header = {
  v: 2,
  schema: 1,
  from: FROM,
  to: TO,
  generatedAt: new Date().toISOString(),
  reset: ['question_categories'],
  counts: {
    papers: p.added.length + p.changed.length,
    questions: q.added.length + q.changed.length,
    questionCategories: qc.length,
    deletedQuestions: qDeleted.length,
    deletedPapers: p.deleted.length,
  },
};

fs.mkdirSync(OUT, { recursive: true });
const safe = (s) => String(s).replace(/[^\w.\-]/g, '_');
const file = path.join(OUT, `delta-${safe(FROM)}-${safe(TO)}.json.gz`);

let rawSize = 0;
const rawHash = crypto.createHash('sha256');
await new Promise((resolve, reject) => {
  const out = fs.createWriteStream(file);
  const gz = zlib.createGzip({ level: 9 });
  let buf = '';
  const flush = () => { if (buf) { rawSize += Buffer.byteLength(buf); rawHash.update(buf); gz.write(buf); buf = ''; } };
  const line = (obj) => {
    buf += JSON.stringify(obj) + '\n';
    if (buf.length > 1 << 20) flush();
  };
  out.on('error', reject);
  gz.on('error', reject);
  gz.pipe(out);
  out.on('finish', resolve);
  line(header);
  for (const r of [...p.added, ...p.changed]) line({ t: 'p', r });
  for (const r of [...q.added, ...q.changed]) line({ t: 'q', r });
  for (const r of qc) line({ t: 'c', r });
  for (const id of qDeleted) line({ t: 'dq', id });
  for (const id of p.deleted) line({ t: 'dp', id });
  flush();
  gz.end();
});

const rawSha256 = rawHash.digest('hex');
const gz = fs.readFileSync(file);
const sha256 = crypto.createHash('sha256').update(gz).digest('hex');

console.log(`\n题库增量: ${FROM} → ${TO}`);
console.log(`  papers    新增 ${p.added.length} / 改动 ${p.changed.length} / 删除 ${p.deleted.length}`);
console.log(`  questions 新增 ${q.added.length} / 改动 ${q.changed.length} / 删除题号 ${qDeleted.length}`);
console.log(`  question_categories ${qc.length} 行（全量）`);
console.log(`  原始 ${(rawSize / 1048576).toFixed(2)} MB → 压缩 ${(gz.length / 1048576).toFixed(2)} MB`);
console.log(`  输出 ${file}`);
console.log(`  sha256 ${sha256}`);
console.log(`\nmanifest 里这样写：`);
console.log(JSON.stringify({
  from: FROM,
  to: TO,
  url: `https://github.com/CHAOYUE116/shangan/releases/download/tiku-${TO}/${path.basename(file)}`,
  size: gz.length, gz: true,
  sha256: rawSha256,
  gzSha256: sha256,
  rawSize,
}, null, 2));

fs.writeFileSync(file.replace(/\.json\.gz$/, '.meta.json'), JSON.stringify({
  from: FROM, to: TO, targetSha256, url: path.basename(file), size: gz.length, sha256, rawSha256, rawSize,
  counts: {
    papersAdded: p.added.length, papersChanged: p.changed.length,
    questionsAdded: q.added.length, questionsChanged: q.changed.length,
    questionsDeleted: qDeleted.length,
    questionCategories: qc.length,
  },
}, null, 2), 'utf8');
