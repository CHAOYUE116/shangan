import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import {createLocalApi} from './public/lib/local-queries.js';
import {buildCatalog,currentCounts,unpack} from './public/lib/catalog.js';
import {isGradable} from './public/lib/grading.js';
const db=new DatabaseSync('app-assets/tiku_app.db',{readOnly:true});
db.exec('PRAGMA query_only=ON;PRAGMA temp_store=MEMORY;');
let calls=0,maxRows=0;
const engine={get:(s,...p)=>{calls++;return db.prepare(s).get(...p)},all:(s,...p)=>{
 calls++;
 const rows=db.prepare(s).all(...p);
 if(/SELECT \* FROM questions/i.test(s))maxRows=Math.max(maxRows,rows.length);
 return rows;
}};
const meta=JSON.parse(fs.readFileSync('public/next/qc-counts.json'));
globalThis.__QC_COUNTS__=meta;
globalThis.NativeDB={getDbVersion:()=>'old'};
assert.equal(currentCounts(),null);
globalThis.NativeDB.getDbVersion=()=>fs.readFileSync('app-assets/db-version.txt','utf8').trim();
assert.equal(currentCounts(),meta);
const sample='公务员·行测',first=unpack(meta.catalog.available[sample])[0];
const blocked=db.prepare('SELECT questionId FROM questions WHERE paperId=8996018 LIMIT 1').get()?.questionId;
const api=createLocalApi(engine,engine,{doneIds:new Map([[sample,new Set([first,blocked,-1])]])});
const sub=api.subjects();
assert.equal(calls,0,'首页无需扫描题表');
assert.equal(sub.find(x=>x.subjectName===sample).done,1);
if(blocked!=null) {
 assert.equal(api.paperById(8996018).questions.length,0);
 assert.equal(api.questionById(blocked,8996018).blocked,true);
}
const groups=new Map(),members=new Map();
for(const m of engine.all('SELECT * FROM q_material_map WHERE material_id IS NOT NULL')){
 const k=m.subject+'|'+m.material_id;
 groups.set(m.subject+'|'+m.question_id,k);
 if(!members.has(k)) members.set(k,new Set());
 members.get(k).add(m.question_id);
}
const bad=new Set(engine.all('SELECT id FROM questions WHERE q_bad=1').map(q=>q.id));
const keyOf=new Map();
for(const r of db.prepare('SELECT id,questionId,paperId FROM questions').iterate())keyOf.set(r.paperId+'|'+r.questionId,r.id);
let n=0,volumes=0,collections=0,pages=0,largest=0,units=0;
for(const s of sub) {
 const {subjectName:subject}=s;
 const direct=db.prepare('SELECT COUNT(DISTINCT q.questionId) n,COUNT(DISTINCT CASE WHEN coalesce(q.q_bad,0)=0 THEN q.questionId END) good FROM questions q JOIN papers p ON p.id=q.paperId WHERE p.subjectName=?').get(subject);
 assert.equal(s.unique,direct.n);
 assert.equal(s.unblocked,direct.good);
 assert.equal(s.questions,new Set(unpack(meta.catalog.available[subject])).size);
 assert.ok(s.questions<=s.unblocked);
 const papers=api.papers(subject,null,2000);
 const sets=api.collections(subject,null,2000);
 assert.equal(s.papers,papers.length);
 assert.equal(s.collections,sets.length);
 for(const p of [...papers,...sets]){
   assert(p.questionCount>0);
   const visited=new Set();
   function check(rows) {
     assert(rows.length);
     const ids=new Set(rows.map(q=>q.id));
     assert.equal(ids.size,rows.length);
     for(const q of rows) {
       assert.equal(q.paperId,p.id);
       const rowid=keyOf.get(p.id+'|'+q.id);
       assert(rowid && !bad.has(rowid));
       if(!/申论|综应/.test(subject))assert(isGradable(q));
       const group=groups.get(subject+'|'+q.id);
       if(group) {
         for(const id of members.get(group))assert(ids.has(id),'材料组不能缺题');
         units++;
       }
       assert(!visited.has(q.id));visited.add(q.id);
       n++;
     }
   }
   if(p.kind==='collection') {
     collections++;
     const info=api.paperById(p.id);
     assert.equal(info.questions.length,0);
     assert.equal(info.nextOffset,0);
     let offset=0;
     do {
       const page=api.paperById(p.id,{offset,limit:5000});
       assert(page.questions.length<=40);
       if(page.nextOffset!=null)assert(page.nextOffset>offset);
       offset=page.nextOffset;
       check(page.questions);
       largest=Math.max(largest,Buffer.byteLength(JSON.stringify(page)));
       pages++;
     } while(offset!==null);
   } else {
     assert(p.rowCount<=200);
     check(api.paperById(p.id).questions);
     volumes++;
   }
   assert.equal(visited.size,p.questionCount,'卷 '+p.id);
 }
}
assert(maxRows<=24);
assert.deepEqual(buildCatalog(engine),meta.catalog);
console.log({volumes,collections,pages,n,units,maxRows,largest});
db.close();
