import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import crypto from 'node:crypto';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shangan-delta-'));
const script=fileURLToPath(new URL('./tools/build-tiku-delta.mjs',import.meta.url));
const old=path.join(dir,'old.db'), next=path.join(dir,'new.db');
const out=path.join(dir,'release');
const run=()=>spawnSync(process.execPath,[script,'--old',old,'--new',next,'--from','0.5.59','--to','0.5.60','--out',out],{encoding:'utf8'});
function change(file,sql) {
  const db=new DatabaseSync(file);
  try { db.exec(sql); } finally { db.close(); }
}
function digest(data) {return crypto.createHash('sha256').update(data).digest('hex');}
try {
  change(old,[
    'CREATE TABLE questions(id INTEGER PRIMARY KEY,questionId INTEGER,paperId INTEGER,optionsHtml TEXT,q_bad INTEGER)',
    'CREATE TABLE papers(id INTEGER PRIMARY KEY,name TEXT)',
    'CREATE TABLE question_categories(question_id INTEGER,category TEXT)',
    'CREATE TABLE materials(id INTEGER,content TEXT)',
    "INSERT INTO papers VALUES (1,'甲'),(2,'乙')",
    "INSERT INTO questions VALUES(1,99,1,'图甲',0),(2,99,2,'图乙',0),(3,100,2,'待删',0)",
    "INSERT INTO question_categories VALUES(99,'旧')",
  ].join(';'));
  fs.copyFileSync(old,next);
  change(next,"UPDATE questions SET q_bad=1 WHERE id=2;UPDATE questions SET optionsHtml='新图' WHERE id=1;DELETE FROM questions WHERE id=3;UPDATE question_categories SET category='新';");
  const result=run();
  assert.equal(result.status,0,result.stderr);
  const file=path.join(out,'delta-0.5.59-0.5.60');
  const meta=JSON.parse(fs.readFileSync(file+'.meta.json'));
  const gz=fs.readFileSync(file+'.json.gz');
  const raw=gunzipSync(gz);
  assert.equal(meta.sha256,digest(gz));assert.equal(meta.rawSha256,digest(raw));
  assert.equal(meta.rawSize,raw.length);assert.equal(meta.size,gz.length);
  const [head,one,two,category,deletion]=raw.toString().trimEnd().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(head.counts,{papers:0,questions:2,questionCategories:1,deletedQuestions:1,deletedPapers:0});
  assert.equal(one.r.optionsHtml,'新图');assert.equal(two.r.q_bad,1);
  assert.equal(category.r.category,'新');assert.equal(deletion.id,100);
  change(next,"DELETE FROM questions WHERE id=2");
  const failure=run();
  assert.notEqual(failure.status,0);assert.match(failure.stderr,/部分试卷副本/);
  change(next,"INSERT INTO materials VALUES(1,'新材料')");
  const unsupported=run();
  assert.notEqual(unsupported.status,0);assert.match(unsupported.stderr,/materials 表内容已变化/);
  change(next,'DROP TABLE question_categories');
  assert.notEqual(run().status,0);
  console.log('✓ 增量的试卷副本、选项图、屏蔽位、分类、删除、双摘要；不支持的变化阻止发布错误增量');
} finally {
  if (path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('shangan-delta-')) fs.rmSync(dir,{recursive:true,force:true});
}
