// 同版本安装包直接使用构建期索引。这里只保存行号、题号与计数，不复制题面或作答。
import {isGradable, questionKind} from './grading.js';
import {isEssay, paperScope, scopeMatches} from './selection.js';

export const CATALOG_SCHEMA = 3;
export const isCollection = (p,n) => n>200 || /粉笔扫描|散题|zzcc|扫描导入/i.test([p.category,p.name].join(' '));
export const eligible = (q,subject) => !Number(q.q_bad) &&
  (isGradable(q) || (isEssay(subject) && questionKind(q)==='subjective'));

export function currentCounts() {
  const index=globalThis.__QC_COUNTS__;
  if (index?.schema!==CATALOG_SCHEMA || !index?.catalog || !index?.version) return null;
  if (globalThis.NativeDB) {
    try {
      if (String(globalThis.NativeDB.getDbVersion()).trim().split(/\s+/)[0]!==index.version) return null;
    } catch { return null; }
  }
  return index;
}

export const deltas = ids => [...ids].sort((a,b)=>a-b).map((n,i,a)=>i ? n-a[i-1] : n);
export function unpack(ids) {
  let pos=0;
  return (ids||[]).map(delta=>pos+=delta);
}
const numbers = () => ({raw:new Set(),good:new Set(),usable:new Set(),papers:0,collections:0});
const totals = n => ({unique:n.raw.size,unblocked:n.good.size,questions:n.usable.size,papers:n.papers,collections:n.collections});
function record(n,id,blocked,valid) {
  n.raw.add(id);
  if (!blocked) n.good.add(id);
  if (valid) n.usable.add(id);
}

// 只在构建时、HTTP 第一次读取或旧版本缺少匹配的索引时计算。按主键分页，防止桥接整个题表。
// 同卷材料不完整时整组跳过。跨卷练习由 selection 在指定范围内重新验证整组。
export function buildCatalog(db,practice=db) {
  const meta=new Map(db.all('SELECT id,subjectName,category,name FROM papers ORDER BY id').map(p=>[p.id,p]));
  const fields=new Set(db.all("PRAGMA table_info(questions)").map(c=>c.name));
  const bad=fields.has('q_bad')?'q_bad':'0 AS q_bad';
  const group=new Map(),members=new Map();
  for (const {subject,question_id,material_id} of practice.all(
      'SELECT subject,question_id,material_id FROM q_material_map WHERE material_id IS NOT NULL')) {
    const key=subject+'|'+material_id;
    if (!members.has(key)) members.set(key,new Set());
    members.get(key).add(question_id);
    group.set(subject+'|'+question_id,key);
  }
  const byPaper=new Map(),subjects=new Map(),categories=new Map();
  for(const p of meta.values()) {
    byPaper.set(p.id,new Map());
    if (!subjects.has(p.subjectName)) subjects.set(p.subjectName,numbers());
    const key=p.subjectName+'|'+p.category;
    if (!categories.has(key)) categories.set(key,numbers());
  }
  let after=-1;
  for(;;) {
    const page=db.all('SELECT id,paperId,questionId,type,questionType,options,answer,answerIndex,'+bad+
      ' FROM questions WHERE id>? ORDER BY id LIMIT 480',after);
    if (!page.length) break;
    if (after>=page[page.length-1].id) throw Error('题库游标未前进');
    after=page[page.length-1].id;
    for (let q of page) {
      const p=meta.get(q.paperId);
      if (!p) continue;
      if (db.resolveRow && [2,3].includes(q.type) && !String(q.answer??'').trim() && !(q.answerIndex!=null && q.answerIndex>=0)) {
        q=db.resolveRow(db.get('SELECT * FROM questions WHERE id=?',q.id));
      }
      const blocked=!!Number(q.q_bad) || db.blockedIds?.has(q.questionId);
      const valid=!blocked && eligible(q,p.subjectName);
      const rows=byPaper.get(q.paperId);
      if (!rows.has(q.questionId) || valid) rows.set(q.questionId,{id:q.id,valid});
      record(subjects.get(p.subjectName),q.questionId,blocked,valid);
      record(categories.get(p.subjectName+'|'+p.category),q.questionId,blocked,valid);
    }
  }
  const data={papers:{},subjects:{},available:{},categories:{},scopes:{},units:{}};
  // 按实际年份存储。跨年时由调用方计算窗口，无需更新预计算文件。
  const scopes=new Map();
  for (const [pid,rows] of byPaper) {
    const p=meta.get(pid);
    const subject=subjects.get(p.subjectName),cat=categories.get(p.subjectName+'|'+p.category);
    if(!scopes.has(p.subjectName)) scopes.set(p.subjectName,new Map());
    const scope=paperScope(p);
    const key=scope.year*2+Number(scope.mock);
    const byScope=scopes.get(p.subjectName);
    if(!byScope.has(key)) byScope.set(key,new Set());
    const bucket=byScope.get(key);
    for(const [qid,row] of rows) if(row.valid) bucket.add(qid);
    const collection=isCollection(p,rows.size);
    const units=[],omit=[],visited=new Set();
    let n=0;
    for (const [qid,row] of rows) {
      const key=group.get(p.subjectName+'|'+qid);
      const ids=key ? [...members.get(key)] : [qid];
      if (key && visited.has(key)) continue;
      if (key) visited.add(key);
      if (ids.every(id=>rows.get(id)?.valid)) {
        n+=ids.length;
        if(collection) units.push(key ? ids.map(id=>rows.get(id).id) : row.id);
      } else {
        for(const id of ids) if(rows.has(id)) omit.push(rows.get(id).id);
      }
    }
    data.papers[pid]=collection ? [rows.size,n,null,units] : [rows.size,n,omit];
    if(n) for(const c of [subject,cat]) c[collection?'collections':'papers']++;
  }
  for(const [name,c] of subjects) {
    for(const [key,ids] of members) if(key.startsWith(name+'|') && ![...ids].every(id=>c.usable.has(id))) {
      for(const id of ids)c.usable.delete(id);
    }
    data.subjects[name]=totals(c);
    data.available[name]=deltas(c.usable);
    data.scopes[name]=[...scopes.get(name)].map(([key,ids])=>[key,deltas([...ids].filter(id=>c.usable.has(id)))]);
    data.units[name]=[...members].filter(([key,ids])=>key.startsWith(name+'|') && c.usable.has(ids.values().next().value))
      .map(([,ids])=>[...ids].sort((a,b)=>a-b));
    data.categories[name]=[];
    for(const [key,cat] of categories) if(key.startsWith(name+'|')) {
      for (const id of cat.usable) if (!c.usable.has(id)) cat.usable.delete(id);
      const category=key.slice(name.length+1);
      if (cat.usable.size && !(name==='事业编·综应' && /^联考[BCD]类$/.test(category)))
        data.categories[name].push({category,...totals(cat)});
    }
    data.categories[name].sort((a,b)=>b.papers-a.papers || String(a.category).localeCompare(String(b.category),'zh'));
  }
  return data;
}

export function createCatalog(db,practice,serialize) {
  let cache;
  const sets=new Map();
  const get=()=>cache || (cache = currentCounts()?.catalog || buildCatalog(db,practice));
  function available(subject) {
    if (!sets.has(subject)) sets.set(subject,new Set(unpack(get().available[subject])));
    return sets.get(subject);
  }
  function units(subject) { return get().units[subject]||[]; }
  function scope(subject,request) {
    if(!request.years && !['0','1'].includes(request.mock)) return available(subject);
    const ids=new Set();
    for(const [key,compressed] of get().scopes[subject]||[]) {
      if(scopeMatches({year:Math.floor(key/2),mock:!!(key%2)},request)) {
        for (const id of unpack(compressed)) ids.add(id);
      }
    }
    for(const group of units(subject)) if(!group.every(id=>ids.has(id))) for(const id of group) ids.delete(id);
    return ids;
  }
  function subjects(doneIds,doneCounts) {
    return Object.entries(get().subjects).sort(([a],[b])=>a.localeCompare(b)).map(([subjectName,summary])=>{
      const done=doneIds?.get(subjectName);
      const count=done ? [...done].filter(id=>available(subjectName).has(+id)).length : doneCounts?.get(subjectName) || 0;
      return {subjectName,...summary,done:count};
    });
  }
  function annotate(p) {
    const [raw,n,,units]=get().papers[p.id]||[0,0];
    return {...p,declaredCount:p.questionCount,rowCount:raw,questionCount:n,
      kind:units || isCollection(p,raw) ? 'collection' : 'paper'};
  }
  function list(subject,category,limit=50,kind='paper') {
    if(!subject) throw Error('缺少 subject');
    const rows=db.all('SELECT id,category,name,questionCount,difficulty FROM papers WHERE subjectName=? ORDER BY category,id DESC',subject);
    return rows.filter(p=>!category || p.category===category).map(annotate)
      .filter(p=>p.kind===kind && p.questionCount>0).slice(0,Math.max(0,Math.min(limit,2000)));
  }
  function detail(id,options={}) {
    const row=db.get('SELECT id,subjectName,category,name,questionCount,difficulty,chapters FROM papers WHERE id=?',id);
    if (!row) throw Object.assign(Error('试卷不存在'),{status:404});
    const paper=annotate(row);
    try {paper.chapters=JSON.parse(paper.chapters||'[]');} catch {paper.chapters=[];}
    paper.questions=[];
    if(!paper.questionCount) return paper;
    const [,,omit,units]=get().papers[id];
    if (paper.kind==='collection' && options.limit==null) {
      paper.nextOffset=0;
      return paper;
    }
    const actual=Number(db.get('SELECT COUNT(*) n FROM questions WHERE paperId=?',id)?.n);
    if (actual!==paper.rowCount || (!units && actual>200)) throw Error('目录与题库不一致，请重载题库');
    let ids;
    if(units) {
      const limit=Math.min(40,Math.max(1,Math.floor(Number(options.limit)||20)));
      let offset=Math.max(0,Math.floor(Number(options.offset)||0));
      ids=[];
      for(;offset<units.length;offset++) {
        const unit=[units[offset]].flat();
        if (unit.length>40) throw Error('材料组超过可展示上限，请按题目查看');
        if (ids.length && ids.length+unit.length>limit) break;
        ids.push(...unit);
      }
      paper.nextOffset=offset<units.length ? offset : null;
    } else {
      const skip=new Set(omit);
      ids=db.all('SELECT id FROM questions WHERE paperId=? ORDER BY id LIMIT 201',id).map(x=>x.id).filter(k=>!skip.has(k));
    }
    const rows=new Map();
    for(let i=0;i<ids.length;i+=24) {
      const chunk=ids.slice(i,i+24);
      for(const q of db.all('SELECT * FROM questions WHERE id IN ('+chunk.map(()=>'?').join(',')+')',...chunk)) rows.set(q.id,q);
    }
    // 只取当前卷/页用到的材料。部分旧卷题干未内嵌材料，仍须从映射表补齐。
    const refs=new Map(),groups=new Map(),texts=new Map();
    if(rows.size) {
      const qids=[...rows.values()].map(q=>q.questionId);
      const mapped=practice.all('SELECT question_id,material_id FROM q_material_map WHERE subject=? AND material_id IS NOT NULL AND question_id IN ('+qids.map(()=>'?').join(',')+')',paper.subjectName,...qids);
      for(const m of mapped) {
        refs.set(m.question_id,m.material_id);
        if(!groups.has(m.material_id)) groups.set(m.material_id,[]);
        groups.get(m.material_id).push(m.question_id);
      }
      for(const ids of groups.values()) ids.sort((a,b)=>a-b);
      const keys=[...groups.keys()];
      if(keys.length)for(const m of practice.all('SELECT material_id,content FROM q_materials WHERE subject=? AND material_id IN ('+keys.map(()=>'?').join(',')+')',paper.subjectName,...keys)) texts.set(m.material_id,m.content);
    }
    for(const key of ids) {
      const q=db.resolveRow?.(rows.get(key)) || rows.get(key);
      if (!q || q.paperId!==paper.id || !eligible(q,paper.subjectName) || db.blockedIds?.has(q.questionId))
        throw Error('当前卷内容已更新，请重载题库');
      const groupId=refs.get(q.questionId)??null;
      const group=groups.get(groupId)||[q.questionId];
      const data=serialize({...q,paperName:paper.name});
      paper.questions.push({...data,subject:paper.subjectName,groupId,
        groupIndex:group.indexOf(q.questionId),groupTotal:group.length,material:data.material||texts.get(groupId)||null});
    }
    return paper;
  }
  function matchRecords(rows) {
    // 进度只统计仍属于原卷且可练的行。旧作答即使不在本卷，也保留在历史统计里。
    const filtered=rows.filter(r=>Number(r.paper_id)>0 && get().papers[r.paper_id]?.[1]>0 && !get().papers[r.paper_id]?.[3]);
    const wanted=new Set(filtered.map(r=>r.paper_id+'|'+r.question_id));
    const ids=[...new Set(filtered.map(r=>Number(r.question_id)).filter(Number.isSafeInteger))];
    const present=new Set();
    for (let i=0;i<ids.length;i+=300) {
      const part=ids.slice(i,i+300);
      for(const q of db.all('SELECT id,questionId,paperId FROM questions WHERE questionId IN ('+part.map(()=>'?').join(',')+')',...part)) {
        const key=q.paperId+'|'+q.questionId;
        if(wanted.has(key) && !get().papers[q.paperId][2].includes(q.id))present.add(key);
      }
    }
    return filtered.filter(r=>present.has(r.paper_id+'|'+r.question_id));
  }
  return {subjects,available,scope,units,detail,list,matchRecords,categories:subject=>get().categories[subject]||[]};
}
