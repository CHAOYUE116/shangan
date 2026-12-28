// test-custom-practice.mjs — 自定义刷题 + 背题模式数据层 + 题库精简回归测试（2026-08-16 新增功能）
// 覆盖：year 年份过滤（all/3/5/10/缺省近十年）、difficulty 难度过滤（单题 + 材料组整组剔除）、
//       custom=1 题量控制（fetchN 多抽凑满 / n 上限 50）、统计口径（subjects/chapters）、
//       离线端（lib/local-queries.mjs）同构、既有随机题量规则不回归。
// 运行：node --test test-custom-practice.mjs（自动起 server 于随机端口，测完关闭）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {startTestServer} from './tools/tests/with-server.mjs';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import {normalizeRequest,paperMatches} from './public/lib/selection.js';
import { createLocalApi } from './lib/local-queries.mjs';

let service, base;
before(async () => {
  service=await startTestServer();
  base=service.base;
});
after(async () => { await service?.close(); });

const enc = encodeURIComponent;
const XC = enc('公务员·行测'), ZC = enc('事业编·职测'), SL = enc('公务员·申论');

// 题库直查（年份/难度反查 + 材料组预检）
const db = new DatabaseSync('tiku.db', { readOnly: true });
const pdb = new DatabaseSync('tiku-index.db', { readOnly: true });
const now=new Date().getFullYear();
const snapshot=JSON.parse(fs.readFileSync('tools/tests/bank-snapshot.json'));
after(()=>{ db.close();pdb.close(); });

// 按本次选中的题号和卷号核对年份。联考试卷可以复用题号，卷名也可能以省名开头。
function yearOf(source,q) {
  const row=source.prepare('SELECT p.name,p.subjectName FROM questions q JOIN papers p ON p.id=q.paperId WHERE q.questionId=? AND q.paperId+0=?').get(q.id,q.paperId);
  assert.ok(row,'本库缺少题号与卷号 '+q.id+'/'+q.paperId);
  assert.equal(row.subjectName,'公务员·行测');
  return Number(row.name.match(/20\d{2}/)?.[0]||0);
}
function assertAllYearsGE(qs,min,label,source=db) {
  assert(qs.length,label+' 不应为空');
  for(const q of qs) {
    const y=yearOf(source,q);
    assert(y>=min && y<=now,label+' 题 '+q.id+' 卷 '+q.paperId+' 年份 '+y);
  }
}
// 断言：每个返回题难度都在 [lo, hi] 区间
const assertAllDiffs = (qs, lo, hi, label) => {
  assert(qs.length,label+' 不应为空');
  for (const q of qs) {
    assert.ok(q.difficulty != null && q.difficulty >= lo && q.difficulty <= hi,
      `${label}: 题 ${q.id} 难度 ${q.difficulty} 不在 [${lo},${hi}]`);
  }
};

async function getQ(path) {
  const res = await fetch(base + path);
  assert.equal(res.status, 200, `请求失败: ${path} -> ${res.status}`);
  const data = await res.json();
  assert.ok(Array.isArray(data), `非数组返回: ${path}`);
  return data.filter((q) => q.id != null); // 材料组拆分行 id 即题 id
}

// ==================== 年份过滤 ====================
test('year 缺省（近十年）：返回题卷年均在近十年', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=50&custom=1`);
  assert.equal(qs.length, 50);
  assertAllYearsGE(qs, now-9, '缺省近十年');
});

test('year=3：返回题卷年均在近三年', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=50&year=3&custom=1`);
  assert.equal(qs.length, 50);
  assertAllYearsGE(qs, now-2, 'year=3');
});

test('year=5：返回题卷年均在近五年', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=50&year=5&custom=1`);
  assert.equal(qs.length, 50);
  assertAllYearsGE(qs, now-4, 'year=5');
});

test('year=all：核对本次返回的每一个题号与卷号，旧题由固定样本单测',async()=>{
  const qs=await getQ(`/api/practice?subject=${XC}&n=50&year=all&custom=1`);
  assert.equal(qs.length,50);
  for(const q of qs) yearOf(db,q);
});

test('year 参数非法值（abc/0）回退近十年', async () => {
  for (const y of ['abc', '0', '2']) {
    const qs = await getQ(`/api/practice?subject=${XC}&n=30&year=${y}&custom=1`);
    assertAllYearsGE(qs, now-9, `year=${y} 回退近十年`);
  }
});

// ==================== 难度过滤 ====================
test('difficulty=easy：返回题难度全部 1-3', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=50&difficulty=easy&custom=1`);
  assertAllDiffs(qs, 1, 3, 'easy');
});

test('difficulty=balanced：返回题难度全部 3-6', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=50&difficulty=balanced&custom=1`);
  assertAllDiffs(qs, 3, 6, 'balanced');
});

test('difficulty=hard：返回题难度全部 5-9（含材料组补充题）', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=50&difficulty=hard&custom=1`);
  assertAllDiffs(qs, 5, 9, 'hard');
});

test('材料组整组剔除：组内存在难度<5 的组不出现在 hard 结果中', async () => {
  // 预查：找一个组内难度不一致的材料组（成员难度 <5 与 >=5 混合）
  const gids = pdb.prepare(`SELECT material_id FROM q_material_map WHERE subject = '公务员·行测' AND material_id IS NOT NULL GROUP BY material_id`).all().map((r) => r.material_id);
  let badGid = null, badMembers = [];
  for (const gid of gids) {
    const members = pdb.prepare(`SELECT question_id FROM q_material_map WHERE material_id = ?`).all(gid).map((r) => r.question_id);
    const diffs = db.prepare(`SELECT DISTINCT difficulty FROM questions WHERE questionId IN (${members.map(() => '?').join(',')})`).all(...members).map((r) => r.difficulty);
    if (diffs.some((d) => d != null && d < 5) && diffs.some((d) => d != null && d >= 5)) { badGid = gid; badMembers = members; break; }
  }
  assert.ok(badGid != null, '题库中应存在组内难度不一致的材料组（预检）');
  // hard 请求（多抽多组，尽量覆盖）——返回中不得出现 bad 组任何题
  for (let i = 0; i < 3; i++) {
    const qs = await getQ(`/api/practice?subject=${XC}&n=50&difficulty=hard&custom=1`);
    const hit = qs.filter((q) => q.groupId === badGid || badMembers.includes(q.id));
    assert.equal(hit.length, 0, `第${i + 1}次：整组剔除失效，命中 ${hit.length} 题（组 ${badGid}）`);
  }
});

test('difficulty=random：不限难度（含未标注题可出）', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=50&difficulty=random&custom=1`);
  assert.ok(qs.length >= 30, `random 应出足量题，实际 ${qs.length}`);
});

// ==================== custom 题量控制 ====================
test('custom=1 & n=30 & random：恰好 30 题', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=30&custom=1`);
  assert.equal(qs.length, 30, `期望 30，实际 ${qs.length}`);
});

test('custom=1 & n=15 & hard：10-15 题（材料组剔除后仍接近目标）', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=15&difficulty=hard&custom=1`);
  assert.ok(qs.length >= 10 && qs.length <= 15, `期望 10-15，实际 ${qs.length}`);
});

test('custom=1 & n=60：n 上限 50 生效', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=60&custom=1`);
  assert.ok(qs.length <= 50, `n=60 应被限制到 50，实际 ${qs.length}`);
});

test('custom=1 不影响既有规则：非 custom 行测仍固定 15 题', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&n=15`);
  assert.equal(qs.length, 15);
});

test('group+sub+difficulty：言语理解与表达 easy 全 1-3 且 <=10', async () => {
  const qs = await getQ(`/api/practice?subject=${XC}&group=${enc('言语理解与表达')}&sub=${enc('全部')}&difficulty=easy&custom=1&n=10`);
  assert.ok(qs.length <= 10, `期望 <=10，实际 ${qs.length}`);
  assertAllDiffs(qs, 1, 3, 'group easy');
});

test('职测 custom 抽题正常（难度 easy 全 1-3）', async () => {
  const qs = await getQ(`/api/practice?subject=${ZC}&n=20&difficulty=easy&custom=1`);
  assertAllDiffs(qs, 1, 3, '职测 easy');
});

// 独立 SQL 核对本库题号数，分开核对原始库和离线库各自的版本快照。
function checkSubjects(source,subjects,expected) {
  const actual=Object.fromEntries(subjects.map(({subjectName,done,...counts})=>[subjectName,counts]));
  assert.deepEqual(actual,expected,'题库有变更时先核实版本与独立计数，再更新 bank-snapshot.json');
  const counts=source.prepare('SELECT p.subjectName, COUNT(DISTINCT q.questionId) n FROM questions q JOIN papers p ON p.id=q.paperId GROUP BY p.subjectName').all();
  for(const r of counts) {
    const s=actual[r.subjectName];
    assert.equal(s.unique,r.n);
    assert(s.questions>0 && s.questions<=s.unblocked && s.unblocked<=s.unique);
  }
}
test('服务端科目、完整套卷与散题集合按版本核对',async()=>{
  const subjects=await (await fetch(base+'/api/subjects')).json();
  checkSubjects(db,subjects,snapshot.server);
});
test('服务端五科章节树完整覆盖可练题号',async()=>{
  for(const [subject,counts] of Object.entries(snapshot.server)) {
    const res=await fetch(base+'/api/chapters?subject='+enc(subject));
    assert.equal(res.status,200);
    const groups=await res.json();
    assert.equal(groups.reduce((sum,g)=>sum+g.total,0),counts.questions,subject);
    assert(groups.every(g=>g.subs.reduce((a,b)=>a+b.total,0)===g.total));
  }
});
test('未标注年份的卷不计入近十年窗口',async()=>{
  const papers=db.prepare("SELECT name FROM papers WHERE subjectName='公务员·行测'").all();
  const request=normalizeRequest('公务员·行测',{year:10});
  assert.equal(paperMatches({name:'缺少年份的测试卷'},request,now),false);
  assert.equal(paperMatches({name:'省级'+(now-10)+'年测试卷'},request,now),false);
  assert.equal(paperMatches({name:'省级'+(now-9)+'年测试卷'},request,now),true);
  assert.equal(paperMatches({name:'省级'+(now+1)+'年测试卷'},request,now),false);
  assert(papers.some(p=>!p.name.match(/^20\d{2}/) && paperMatches(p,request)));
  const qs=await getQ(`/api/practice?subject=${XC}&year=10&n=30&custom=1`);
  assertAllYearsGE(qs,now-9,'十年窗口');
});

// ==================== 离线端同构（lib/local-queries.mjs） ====================
function offlineApi() {
  const odb = new DatabaseSync('app-assets/tiku_app.db', { readOnly: true });
  const engine = { get: (sql, ...p) => odb.prepare(sql).get(...p), all: (sql, ...p) => odb.prepare(sql).all(...p) };
  return { odb, api: createLocalApi(engine, engine, {}), close: () => odb.close() };
}

test('离线科目、套卷、集合与题库版本快照一致',()=>{
  const {api,odb,close}=offlineApi();
  try {
    assert.equal(fs.readFileSync('app-assets/db-version.txt','utf8').trim().split(/\s+/)[0],snapshot.version);
    checkSubjects(odb,api.subjects(),snapshot.offline);
  }finally{close();}
});

test('离线 year=3：在离线库反查实际卷年',()=>{
  const {api,odb,close}=offlineApi();
  try {
    const qs=api.practice('公务员·行测',{n:30,year:'3',custom:true});
    assert.equal(qs.length,30);
    assertAllYearsGE(qs,now-2,'离线近三年',odb);
  }finally{close();}
});

test('离线 difficulty=hard：估算难度 7-9', () => {
  const { api, close } = offlineApi();
  const qs = api.practice('公务员·行测', { n: 30, difficulty: 'hard', custom: true });
  assert(qs.every(q=>q.difficultyEst>=7 && q.difficultyEst<=9), '离线 hard');
  assert.ok(qs.length >= 15 && qs.length <= 30, `离线 hard 出题 ${qs.length}`);
  close();
});

test('离线 custom & n=30：25-30 题', () => {
  const { api, close } = offlineApi();
  const qs = api.practice('公务员·行测', { n: 30, custom: true });
  assert.ok(qs.length >= 25 && qs.length <= 30, `离线 custom n=30 出题 ${qs.length}`);
  close();
});

test('离线 group+difficulty：言语估算难度 1-4', () => {
  const { api, close } = offlineApi();
  const qs = api.practice('公务员·行测', { group: '言语理解与表达', sub: '全部', difficulty: 'easy', custom: true, n: 10 });
  assert(qs.length && qs.every(q=>q.difficultyEst>=1 && q.difficultyEst<=4),'离线 group easy');
  close();
});

test('离线回归：缺省随机练习仍 15 题、申论 2 题', () => {
  const { api, close } = offlineApi();
  assert.equal(api.practice('公务员·行测', { n: 15 }).length, 15);
  assert.equal(api.practice('公务员·申论', { n: 2 }).length, 2);
  close();
});
