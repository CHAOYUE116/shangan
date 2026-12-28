// 真实离线库。检查目录的覆盖性、实际卷年、题号、整组和进度。所有 SQL 只读。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createLocalApi as legacy} from './lib/local-queries.mjs';
import {createLocalApi, mapChapterToNode} from './public/lib/local-queries.js';
import {unpack} from './public/lib/catalog.js';
import {buildChapterIndex} from './public/lib/chapter-index.js';
import {isGradable,questionKind} from './public/lib/grading.js';

assert.equal(legacy,createLocalApi);
assert.doesNotThrow(()=>mapChapterToNode(null));
const db=new DatabaseSync('app-assets/tiku_app.db',{readOnly:true});
db.exec('PRAGMA query_only=ON;PRAGMA temp_store=memory;');
const meta=JSON.parse(fs.readFileSync('public/next/qc-counts.json'));
globalThis.__QC_COUNTS__=meta;
const stats={doneIds:new Map()};
let sql=0,nodes=0,questions=0,largest=0,empty=[];
const reader={get:(s,...params)=>db.prepare(s).get(...params),all:(s,...params)=>{
  sql++;
  const rows=db.prepare(s).all(...params);
  largest=Math.max(largest,rows.length);
  return rows;
}};
const api=createLocalApi(reader,reader,stats);
const now=new Date().getFullYear();
const year=p=>Number(String(p.name).match(/20\d\d/)?.[0]||0);
const papers=new Map(db.prepare('SELECT id,category,name,subjectName FROM papers').all().map(p=>[p.id,p]));
const valid=new Map();
for (const r of db.prepare('SELECT questionId,paperId,type,questionType,options,answer,answerIndex FROM questions WHERE coalesce(q_bad,0)=0').iterate()){
  const p=papers.get(r.paperId);
  if(!p || /模拟|模考/.test(p.category)||year(p)<now-9||year(p)>now)continue;
  if(!isGradable(r) && !(['公务员·申论','事业编·综应'].includes(p.subjectName) && questionKind(r)==='subjective'))continue;
  if(!valid.has(p.subjectName)) valid.set(p.subjectName,new Set());
  valid.get(p.subjectName).add(r.questionId);
}
for(const {subjectName:subject,questions:total} of api.subjects()) {
  const available=new Set(unpack(meta.catalog.available[subject]));
  const tree=meta.subjects[subject].tree;
  const units=meta.catalog.units[subject];
  const all=tree.flatMap(g=>g.subs.flatMap(s=>unpack(s.ids)));
  assert.equal(all.length,total);
  assert.deepEqual(new Set(all),available);
  const recent=new Set([...available].filter(id=>valid.get(subject)?.has(id)));
  for(const group of units) if(!group.every(id=>recent.has(id))) for(const id of group) recent.delete(id);
  const done=new Set(all.filter((id,i)=>i%7===0));
  done.add(-1);
  stats.doneIds.set(subject,done);
  const before=sql;
  for(const scope of [{year:'all',mock:''},{year:10,mock:'0'}]) {
    const expected=scope.mock ? recent : available;
    const groups=api.chapters(subject,scope.mock,scope.year);
    assert.equal(groups.reduce((n,g)=>n+g.total,0),expected.size,subject);
    assert.equal(groups.reduce((n,g)=>n+g.done,0),[...done].filter(id=>expected.has(id)).length);
    for(const g of groups) {
      assert.equal(g.total,g.subs.reduce((n,s)=>n+s.total,0));
      assert.equal(g.done,g.subs.reduce((n,s)=>n+s.done,0));
      const choices=tree.find(t=>t.group===g.group);
      for(const part of [{name:'全部',total:g.total},...g.subs.filter(s=>s.name!=='全部')]) {
        const ids=new Set(choices.subs.filter(s=>part.name==='全部'||s.name===part.name).flatMap(s=>unpack(s.ids)).filter(id=>expected.has(id)));
        assert.equal(ids.size,part.total);
        const list=api.practice(subject,{...scope,group:g.group,sub:part.name,n:15});
        if(!list.length)empty.push([subject,scope.year,g.group,part.name,part.total]);
        for(const q of list) {
          assert(ids.has(q.id));
          const source=papers.get(q.paperId);
          assert.equal(source.subjectName,subject);
          if(scope.mock) {
            assert(year(source)>=now-9 && year(source)<=now);
            assert.doesNotMatch(source.category||'',/模拟|模考/);
          }
        }
        nodes++;questions+=list.length;
      }
    }
    const kp=api.keypoints(subject,scope.mock,scope.year);
    assert(kp.every(p=>p.questions>0 && p.done<=p.questions));
  }
  assert.deepEqual(buildChapterIndex(reader,reader,subject,available,units),meta.subjects[subject]);
  console.log(subject,{total,recent:recent.size,queries:sql-before});
}
db.close();
console.log({nodes,questions,largest,empty:empty.slice(0,15)});
assert.deepEqual(empty,[],'列出的节点都应能抽题');
