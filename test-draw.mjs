// 用真实卷行校验筛选结果，不能用同题的另一份卷替代。
import { withQualityReference } from './lib/source-quality.mjs';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { createLocalApi } from './public/lib/local-queries.js';
import { createLocalHandler } from './public/local-handler.js';
import { isGradable } from './public/lib/grading.js';

const server=process.argv.find(a=>a.startsWith('--server='))?.slice(9);
if (server) assert.match(server,/^http:\/\/127\.0\.0\.1:\d+$/);
const db=new DatabaseSync(server?'tiku.db':'app-assets/tiku_app.db',{readOnly:true});
const engine={all:(s,...p)=>db.prepare(s).all(...p),get:(s,...p)=>db.prepare(s).get(...p)};
const reference=server ? withQualityReference(engine,'app-assets/tiku_app.db') : engine;
const query=createLocalApi(engine,engine);
const handler=createLocalHandler({query});
async function api(path,opts) {
  if (!server) return handler(path,opts);
  const response=await fetch(server+path,opts);
  assert.equal(response.status,200,path);
  return response.json();
}

const bands=server?{easy:[1,3],balanced:[3,6],hard:[5,9]}:{easy:[1,4],balanced:[5,6],hard:[7,9]};
const actual=db.prepare('SELECT q.*,p.subjectName,p.name,p.category FROM questions q JOIN papers p ON p.id=q.paperId WHERE q.questionId=? AND q.paperId=?');
let tested=0;
function verify(rows,params) {
  assert.equal(new Set(rows.map(q=>q.id)).size,rows.length);
  const groups=new Map();
  for (const [i,q] of rows.entries()) {
    const base=actual.get(q.id,q.paperId);
    const r=reference.resolveRow?.(base) || base;
    assert.equal(q.answer,r.answer);
    assert.ok(r, '卷面不存在 '+q.id+'@'+q.paperId);
    assert.equal(r.subjectName,params.subject);
    assert.equal(q.subject,params.subject);
    assert.ok(!r.q_bad, '命中屏蔽题 '+r.questionId);
    assert.ok(isGradable(r));
    if (params.types) assert.ok(params.types.includes(r.type),'题型 '+r.type);
    if (params.year && params.year!=='all') {
      const y=Number(r.name.match(/20\d{2}/)?.[0]);
      const thisYear=new Date().getFullYear();
      assert.ok(y>=thisYear-params.year+1 && y<=thisYear,'年份 '+r.name);
    }
    if (params.mock==='0') assert.doesNotMatch(r.category||'',/模拟|模考/);
    const band=bands[params.difficulty];
    if (band) {
      const d=server ? r.difficulty:r.difficulty_est;
      assert.ok(d!=null&&d>=band[0]&&d<=band[1],JSON.stringify({d,band,qid:q.id}));
    }
    if(q.groupId!=null) {
      const group=groups.get(q.groupId)||[];
      group.push(i);
      groups.set(q.groupId,group);
      assert.equal(q.groupIndex,group.length-1);
    }
    tested++;
  }
  for (const [gid,idxs] of groups) {
    assert.equal(idxs.length,rows[idxs[0]].groupTotal);
    assert.equal(idxs.length,idxs.at(-1)-idxs[0]+1);
    if(!server) {
      const mapped=engine.all('SELECT DISTINCT question_id FROM q_material_map WHERE material_id=? AND subject=? ORDER BY question_id',gid,params.subject);
      assert.deepEqual(idxs.map(i=>rows[i].id),mapped.map(row=>row.question_id));
    }
  }
}

const xc='公务员·行测',zc='事业编·职测',gj='事业编·公基';
const draw=async params=>{
  const start=performance.now();
  const p=await api('/api/paper/generate',{method:'POST',body:JSON.stringify(params)});
  assert.equal(p.subject,params.subject,JSON.stringify(p.error));
  const rows=p.questions||[];
  assert.ok(rows.length<=params.count);
  if (rows.length<params.count) assert.ok(p.notice||p.error);
  verify(rows,params);
  console.log('✓',params.subject,params.types||'',params.year,params.difficulty,rows.length+'/'+params.count,Math.round(performance.now()-start)+'ms');
  return p;
};
try {
  const drill={subject:xc,n:50,custom:1,year:10,mock:'0',difficulty:'random'};
  const custom=await api('/api/practice?'+new URLSearchParams(drill));
  assert.equal(custom.length,50);
  verify(custom,drill);
  for(const subject of [xc,zc,gj]) for(const count of [15,50]) {
    const paper=await draw({subject,count,year:'all',difficulty:'random',types:[1],mock:'0'});
    assert.equal(paper.total,count);
  }
  const mix=await draw({subject:xc,year:3,types:[2],count:50,difficulty:'random',mock:'0'});
  assert.ok(mix.total>0);
  for (const [subject,types] of [[gj,[2]],[gj,[5]],[zc,[2]],[xc,[3]]]) {
    const paper=await draw({subject,types,count:15,year:5,mock:'0',difficulty:'random'});
    assert.ok(paper.total>0);
  }
  if(!server) for(let i=0;i<6;i++) {
    const paper=await draw({subject:zc,types:[2],count:15,year:5,mock:'0',difficulty:'random'});
    assert.equal(paper.total,15,'无效的旧多选答案不得挤掉有效题');
  }
  for (const difficulty of ['easy','balanced','hard']) {
    const paper=await draw({subject:zc,types:[1,2,3,5],count:20,year:3,mock:'0',difficulty});
    assert.equal(paper.total,20);
  }
  for(const subject of [xc,zc]) {
    const paper=await draw({subject,year:'all',types:[1],count:subject===xc?130:100,difficulty:'random',weak:['数量关系']});
    assert.equal(paper.total,subject===xc?130:100);
    assert.ok(new Set(paper.questions.map(q=>q.module)).size>=4);
    assert.ok(paper.questions.some(q=>q.groupId!=null),'保留材料组');
  }
  const kp=engine.get('SELECT k.kpName FROM question_keypoints k JOIN questions q ON q.questionId=k.questionId JOIN papers p ON p.id=q.paperId WHERE p.subjectName=? AND q.type=1 GROUP BY k.kpName ORDER BY COUNT(*) DESC LIMIT 1',xc);
  const params={subject:xc,year:5,n:15,custom:1,types:[1],mock:'0',keypoint:kp.kpName,difficulty:'balanced'};
  const list=await api('/api/practice?'+new URLSearchParams(params));
  assert.ok(list.length>0);
  verify(list,params);
  for (const q of list) {
    const hit=engine.get('SELECT 1 FROM question_keypoints WHERE kpName=? AND questionId=?',kp.kpName,q.id) ||
      (!server && engine.get('SELECT 1 FROM question_keypoints_ext WHERE kpName=? AND questionId=?',kp.kpName,q.id));
    assert.ok(hit);
  }
  console.log('✓ 单题逐行核对',tested,server?'HTTP':'离线');
}finally{reference.closeReference?.();db.close()}
