// 每个可练题号仅属于一个目录节点。目录、进度和节点练习都用相同的题号集合。
// 在构建阶段生成。运行时如题库已更新，按所选科目重算，不使用其他版本的题号。
import {FENBI_TREE, GONGJI_TREE, FENBI_ZY_TREE, ESSAY_ZY_CONTENT, ESSAY_SL_CONTENT, ESSAY_SL_PATS} from './fenbi-tree.js';
import {currentCounts, deltas, unpack} from './catalog.js';
import {isEssay, normalizeRequest} from './selection.js';

const uncategorized = '未分类';
const other = '其他';
const byName = (a,b) => a<b ? -1 : a>b ? 1 : 0;
const leafMap = new Map();
for (const {group,subs} of FENBI_ZY_TREE) {
  for (const sub of subs) for (const leaf of sub.leaves) leafMap.set(leaf,{group,name:sub.name,leaf});
}

function essayNode(subject,row,points) {
  const zy=subject==='事业编·综应';
  const classify=(rules,text)=>rules.find(([re])=>re.test(text))?.[1];
  for(const name of points||[]) {
    if(zy && leafMap.has(name)) return leafMap.get(name);
    if(!zy) {
      const group=classify(ESSAY_SL_PATS,name);
      if(group) return {group,name};
    }
  }
  const text=String(row.content||'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
  const byText=classify(zy ? ESSAY_ZY_CONTENT : ESSAY_SL_CONTENT,text);
  const chapter=String(row.chapter||'').trim();
  const group=byText || (!zy && classify(ESSAY_SL_PATS,chapter)) || uncategorized;
  const raw=chapter.replace(/^[一二三四五六七八九十]+\s*[、.．]\s*/,'').trim();
  return {group,name:byText || raw.length>36 ? other : raw || other};
}

function structure(subject) {
  if(subject==='事业编·公基') return GONGJI_TREE;
  if(subject==='事业编·综应') return FENBI_ZY_TREE;
  if(subject==='公务员·申论') return ESSAY_SL_PATS.map(([,group])=>({group,subs:[]}));
  return FENBI_TREE.map(g=>g.group!=='资料分析' ? g :
    {group:g.group,subs:['文字资料','统计表','统计图','综合资料'].map(name=>({name}))});
}

function membership(units) {
  const result=new Map();
  for(const ids of units) if(ids.length>1) for(const id of ids) result.set(id,ids);
  return result;
}

// 多题共用一份材料时按整组归类。不同子类不能强行归入第一题的子类。
function groupMaterials(nodes, units) {
  for(const ids of units) {
    if(ids.length<2) continue;
    const known=ids.map(id=>nodes.get(id)).filter(r=>r && r.group!==uncategorized);
    if(!known.length) continue;
    const sameGroup=known.every(r=>r.group===known[0].group);
    const group=sameGroup ? known[0].group : '综合材料';
    const name=sameGroup && known.every(r=>r.name===known[0].name) ? known[0].name : other;
    for(const id of ids) nodes.set(id,{group,name,leaf:nodes.get(id)?.leaf});
  }
}

export function buildChapterIndex(tiku,practice,subject,available,units) {
  const template=structure(subject);
  const order=new Map(template.map((g,i)=>[g.group,i]));
  const subsOf=new Map(template.map(g=>[g.group,g.subs.map(s=>s.name)]));
  const nodes=new Map(), points=new Map();
  const ids=[...available].sort((a,b)=>a-b);
  const ext=tiku.get("SELECT name FROM sqlite_master WHERE type='table' AND name='question_keypoints_ext'");
  // 限制单次 SQL 参数个数与过桥数据量，避免向 WebView 返回整科题面。
  for(let offset=0;offset<ids.length;offset+=240) {
    const part=ids.slice(offset,offset+240);
    const marks=part.map(()=>'?').join(',');
    for(const table of (ext ? ['question_keypoints','question_keypoints_ext'] : ['question_keypoints'])) {
      const rows=tiku.all('SELECT questionId,kpName FROM '+table+' WHERE questionId IN ('+marks+') ORDER BY questionId,kpName',...part);
      for(const {questionId,kpName} of rows) {
        if(!kpName) continue;
        if(!points.has(questionId)) points.set(questionId,new Set());
        points.get(questionId).add(kpName);
      }
    }
    if(isEssay(subject)) {
      const rows=tiku.all('SELECT q.questionId,q.chapter,substr(q.content,1,1200) content FROM questions q '+
        'JOIN papers p ON p.id=q.paperId WHERE p.subjectName=? AND q.questionId IN ('+marks+') ORDER BY q.id',subject,...part);
      for(const row of rows) if(!nodes.has(row.questionId)) nodes.set(row.questionId,essayNode(subject,row,points.get(row.questionId)));
    } else {
      // +subject 使 SQLite 先按 question_id 点查，避免每页重扫整科分类表。
      const rows=practice.all('SELECT question_id,category,sub FROM question_categories WHERE +subject=? AND question_id IN ('+
        marks+') ORDER BY question_id,category,sub',subject,...part);
      for(const r of rows) {
        const group=String(r.category||'').trim() || uncategorized;
        const name=String(r.sub||'').trim();
        const valid=subject==='事业编·公基' || subsOf.get(group)?.includes(name);
        if(!nodes.has(r.question_id)) nodes.set(r.question_id,{group,name:valid && name && name!=='全部' ? name : other});
      }
    }
  }
  groupMaterials(nodes,units);
  const groups=new Map(), byPoint=new Map();
  for(const id of ids) {
    const {group,name,leaf}=nodes.get(id)||{group:uncategorized,name:other};
    if(!groups.has(group)) groups.set(group,new Map());
    const subs=groups.get(group);
    if(!subs.has(name)) subs.set(name,{ids:[],leaves:new Map()});
    const record=subs.get(name);
    record.ids.push(id);
    if(leaf) {
      if(!record.leaves.has(leaf)) record.leaves.set(leaf,[]);
      record.leaves.get(leaf).push(id);
    }
    for(const point of points.get(id)||[]) {
      if(!byPoint.has(point)) byPoint.set(point,new Set());
      byPoint.get(point).add(id);
    }
  }
  const tree=[...groups].map(([group,subs])=>{
    const rank=name=>{const i=subsOf.get(group)?.indexOf(name)??-1;return i<0 ? 999 : i;};
    const rows=[...subs].map(([name,row])=>({name,ids:deltas(row.ids),
      leaves:[...row.leaves].map(([leaf,list])=>[leaf,deltas(list)])}));
    rows.sort((a,b)=>rank(a.name)-rank(b.name) || b.ids.length-a.ids.length || byName(a.name,b.name));
    return {group,subs:rows};
  }).sort((a,b)=>(order.get(a.group)??999)-(order.get(b.group)??999) || byName(a.group,b.group));

  const material=membership(units);
  const kps=[];
  for(const [name,set] of byPoint) {
    // 练习选择器也要求组内所有题都满足考点条件。
    const valid=[...set].filter(id=>!material.has(id) || material.get(id).every(q=>set.has(q)));
    if(valid.length<8) continue;
    const votes=new Map();
    for(const id of valid) {
      const group=nodes.get(id)?.group;
      if(group) votes.set(group,1+(votes.get(group)||0));
    }
    const group=[...votes].sort((a,b)=>b[1]-a[1] || byName(a[0],b[0]))[0]?.[0]||'';
    kps.push([name,valid.length,group,deltas(valid)]);
  }
  kps.sort((a,b)=>b[1]-a[1] || byName(a[0],b[0]));
  return {tree,kps};
}

export function createChapterApi(tiku,practice,catalog,stats) {
  const cache=new Map();
  function load(subject) {
    const ready=currentCounts()?.subjects?.[subject];
    if(ready?.tree) return ready;
    if(!cache.has(subject)) {
      const ids=catalog.available(subject);
      if(!ids.size) return {tree:[],kps:[]};
      cache.set(subject,buildChapterIndex(tiku,practice,subject,ids,catalog.units(subject)));
    }
    return cache.get(subject);
  }
  function chapters(subject,mock='',year='all',doneIds=stats.doneIds) {
    if(!subject) throw new Error('缺少 subject');
    const scope=catalog.scope(subject,normalizeRequest(subject,{mock,year}));
    const done=doneIds?.get(subject);
    const tally=ids=>{
      let total=0,answered=0,ok=0,graded=0;
      for(const id of unpack(ids)) if(scope.has(id)) {
        total++;
        if(!done?.has(id)) continue;
        answered++;
        const mark=stats.last?.get(subject+'|'+id)?.is_correct;
        if(mark!=null) { ok+=Number(mark); graded++; }
      }
      return {total,done:answered,ok,graded};
    };
    const rate=(ok,graded)=>graded ? Math.round(ok*100/graded) : null;
    return load(subject).tree.map(g=>{
      let total=0,done=0,ok=0,graded=0;
      const subs=g.subs.map(s=>{
        const t=tally(s.ids);
        total+=t.total;done+=t.done;ok+=t.ok;graded+=t.graded;
        return {name:s.name,total:t.total,done:t.done,rate:rate(t.ok,t.graded),chapters:[],
          leaves:s.leaves.map(([name,ids])=>({name,total:tally(ids).total})).filter(x=>x.total)};
      }).filter(s=>s.total);
      return {group:g.group,total,done,rate:rate(ok,graded),chapters:[],subs};
    }).filter(g=>g.total);
  }
  function keypoints(subject,mock='',year='all',doneIds=stats.doneIds) {
    if(!subject) return [];
    const scope=catalog.scope(subject,normalizeRequest(subject,{mock,year}));
    const completed=doneIds?.get(subject);
    return load(subject).kps.map(([name,,group,encoded])=>{
      const members=unpack(encoded).filter(id=>scope.has(id));
      return {name,group,questions:members.length,done:completed ? members.filter(id=>completed.has(id)).length : 0};
    }).filter(k=>k.questions).sort((a,b)=>b.questions-a.questions || byName(a.name,b.name));
  }
  function members(request) {
    if(!request.group) return null;
    const group=load(request.subject).tree.find(g=>g.group===request.group);
    // 旧链接中的细类可能已并入“其他”，仍允许按原始分类查询。
    if(!group) return null;
    const subs=group.subs.filter(s=>!request.sub || request.sub==='全部' || s.name===request.sub);
    if(!subs.length) return null;
    const scope=catalog.scope(request.subject,request);
    return subs.flatMap(s=>unpack(s.ids)).filter(id=>scope.has(id));
  }
  return {chapters,keypoints,members};
}
