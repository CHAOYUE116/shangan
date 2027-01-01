// 从索引选行号，再批量取题。候选阶段和材料组展开使用相同的卷、题型、难度及题目限制。
import { isGradable } from './grading.js';
import { FENBI_ZY_TREE } from './fenbi-tree.js';

export const isEssay = subject => subject === '公务员·申论' || subject === '事业编·综应';
const marks = list => list.map(() => '?').join(',');
const numbers = value => (Array.isArray(value) ? value : String(value || '').split(',')).map(Number);
const chunks = (arr, n) => Array.from({length:Math.ceil(arr.length/n)}, (_,i)=>arr.slice(i*n,(i+1)*n));
const years = value => value === 'all' ? 0 : [3,5,10].includes(+value) ? +value : 10;
const raw = {easy:[1,3],balanced:[3,6],hard:[5,9]};
const estimated = {easy:[1,4],balanced:[5,6],hard:[7,9]};

export function shuffled(list) {
  const out = [...list];
  for(let i=out.length-1;i>0;i--) {
    const j = Math.floor(Math.random()*(i+1));
    [out[i],out[j]]=[out[j],out[i]];
  }
  return out;
}

export function normalizeRequest(subject, input = {}, smart = false) {
  if (!subject) throw new Error('缺少科目');
  const requestTypes = input.types;
  const types = requestTypes && String(requestTypes) ?
    [...new Set(numbers(requestTypes).filter(n=>Number.isInteger(n)&&n>0&&n<=100))] : smart ? [1] : [];
  if (requestTypes && String(requestTypes) && !types.length) throw new Error('没有有效的题型');
  const size = Number(smart ? input.count : input.n);
  const count = Math.min(smart ? 130 : 50, Math.max(1,Math.floor(size || (smart ? 20 : 10))));
  const chapters = Array.isArray(input.chapters) ? input.chapters : String(input.chapters || input.chapter || '').split(',');
  return {
    ...input, subject, smart, count, types, mock:String(input.mock ?? ''),
    years:years(input.year ?? (smart || isEssay(subject) ? 'all' : '10')),
    chapters:chapters.map(v=>String(v).trim()).filter(Boolean).slice(0,300),
    custom:input.custom === true || String(input.custom) === '1',
    materialOnly:!smart && isEssay(subject) && String(input.materialOnly)==='1',
  };
}

export function paperScope(paper) {
  return { mock:/模考|模拟/.test(paper.category || ''), year:Number(String(paper.name || '').match(/20\d{2}/)?.[0]) || 0 };
}

export function paperMatches(paper, request, now = new Date().getFullYear()) {
  return scopeMatches(paperScope(paper),request,now);
}

export function scopeMatches({mock,year},request,now = new Date().getFullYear()) {
  if ((request.mock==='0' && mock) || (request.mock==='1' && !mock)) return false;
  if (!request.years) return true;
  return year <= now && year >= now-request.years+1;
}

export function difficultyBand(request, hasEst) {
  const d=request.difficulty;
  if (d && typeof d === 'object' && Number.isFinite(+d.min) && Number.isFinite(+d.max)) return ['difficulty',+d.min,+d.max];
  const band = (hasEst ? estimated : raw)[d];
  return Array.isArray(band) ? [hasEst?'difficulty_est':'difficulty',...band] : null;
}

// 背包只记录每种可达题数的第一条路径。永远以整组为单位，绝不为凑题数切开材料。
export function fitGroups(groups, target, max = target) {
  const paths = Array(max+1).fill(null);
  paths[0] = [];
  for (const group of groups) {
    const n = group.rows.length;
    if (!n || n>max) continue;
    for (let j=max;j>=n;j--) {
      if (!paths[j] && paths[j-n]) paths[j] = [...paths[j-n], group];
    }
    if (paths[target]) return paths[target];
  }
  for (let n=target;n<=max;n++) if (paths[n]) return paths[n];
  for (let n=target-1;n>=1;n--) if (paths[n]) return paths[n];
  return [];
}

function fetchMeta(engine, field, keys, opt, info, limit) {
  if (!keys.length) return [];
  const values = [...keys];
  const conditions = ['q.' + field + ' IN ('+marks(keys)+')'];
  if (info.bad) conditions.push('coalesce(q.q_bad,0)=0');
  // 单篇写作入口先筛选带原文的独立题。不能从随机小样本中碰运气或拆出半组材料。
  if (opt.materialOnly) {
    conditions.push("length(trim(q.material))>0 AND trim(coalesce(q.options,'')) IN ('','[]','null')");
  }
  // 老导入记录把无答案存成字面量 NaN。先移出抽样，避免它们挤掉同条件下的可用行。
  if (!isEssay(opt.subject) || opt.smart || opt.types.length) {
    conditions.push("lower(trim(coalesce(q.answer,''))) NOT IN ('nan','null','undefined')");
  }
  if (opt.types.length) {
    conditions.push('q.type IN ('+marks(opt.types)+')');
    values.push(...opt.types);
  }
  const difficulty = difficultyBand(opt,info.est);
  if (difficulty) {
    conditions.push('q.'+difficulty[0]+' BETWEEN ? AND ?');
    values.push(...difficulty.slice(1));
  }
  if (!opt.smart && opt.chapters.length) {
    conditions.push('q.chapter IN ('+marks(opt.chapters)+')');
    values.push(...opt.chapters);
  }
  if (opt.keypoint || opt.leaves?.length) {
    const names = opt.keypoint ? [opt.keypoint] : opt.leaves;
    const lookup = table => 'q.questionId IN (SELECT questionId FROM '+table+' WHERE kpName IN ('+marks(names)+'))';
    const parts=[lookup('question_keypoints')];
    values.push(...names);
    if (info.ext) { parts.push(lookup('question_keypoints_ext')); values.push(...names); }
    conditions.push('('+parts.join(' OR ')+')');
  }
  const category = opt.group && !opt.leaves?.length;
  const mapping = category || opt.smart;
  if (category) {
    conditions.push('qc.category=?'); values.push(opt.group);
    if (opt.sub && opt.sub!=='全部') {
      conditions.push("coalesce(qc.sub,'')=?"); values.push(opt.sub==='其他'?'':opt.sub);
    }
  }
  if (opt.smart && opt.chapters.length && !opt.template) {
    conditions.push('(q.chapter IN ('+marks(opt.chapters)+') OR qc.category IN ('+marks(opt.chapters)+'))');
    values.push(...opt.chapters,...opt.chapters);
  }
  let sql='SELECT q.id, q.questionId, q.paperId, q.type, q.chapter, q.questionType';
  if (mapping) {
    sql+=' , qc.category AS module, qc.sub AS sub FROM questions q LEFT JOIN question_categories qc ON qc.question_id=q.questionId AND qc.subject=?';
    values.unshift(opt.subject);
  } else sql+=' FROM questions q';
  sql+=' WHERE '+conditions.join(' AND ');
  if (limit) { sql+=' ORDER BY RANDOM() LIMIT ?'; values.push(limit); }
  else sql+=' ORDER BY q.id';
  return engine.all(sql,...values);
}

function moduleIndex(item, template) {
  if (!template) return 0;
  let rank=template.findIndex(m=>m.name===item.module);
  if (rank < 0) rank=template.findIndex(m=>m.subs.some(([group,sub])=>group===item.module && sub===item.sub));
  return rank;
}

function preferModules(groups, opt) {
  if (!opt.template) return groups;
  const used=new Set(), preferred=[];
  for (const [idx,mod] of opt.template.entries()) {
    const pool=groups.filter(g=>g.moduleIndex===idx);
    const wanted=mod.quota;
    if (!wanted) continue;
    const picked=[];
    for (const [subIdx,entry] of mod.subs.entries()) {
      const isXC=entry.length===2;
      const [name,weight]=isXC ? entry : entry.slice(1);
      const candidates=pool.filter(g=>!used.has(g) && g.rows[0].sub===name && (isXC||g.rows[0].module===entry[0]));
      const need=Math.min(wanted-picked.reduce((n,g)=>n+g.rows.length,0),Math.round(wanted*weight/mod.count));
      for(const g of fitGroups(candidates,need)) { g.order=subIdx; picked.push(g);used.add(g); }
    }
    const left=wanted-picked.reduce((n,g)=>n+g.rows.length,0);
    for(const g of fitGroups(pool.filter(g=>!used.has(g)),left)) {picked.push(g);used.add(g);}
    preferred.push(...picked);
  }
  return [...preferred, ...groups.filter(g=>!used.has(g))];
}

export function createSelector(tiku, practice, serialize) {
  let schema;
  const directories=new Map();
  const materialBySubject=new Map();
  function inspect() {
    if (!schema) {
      const columns = new Set(tiku.all("PRAGMA table_info(questions)").map(row=>row.name));
      schema = { bad:columns.has('q_bad'), est:columns.has('difficulty_est'),
        ext:!!tiku.get("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='question_keypoints_ext'") };
    }
    return schema;
  }
  function directory(subject) {
    if (!directories.has(subject)) directories.set(subject,tiku.all('SELECT id,category,name FROM papers WHERE subjectName=?',subject));
    return directories.get(subject);
  }
  function materialIndex(subject) {
    if (materialBySubject.has(subject)) return materialBySubject.get(subject);
    const group=new Map(), members=new Map();
    for(const {question_id,material_id} of practice.all('SELECT question_id,material_id FROM q_material_map WHERE subject=? AND material_id IS NOT NULL',subject)) {
      group.set(question_id,material_id);
      if (!members.has(material_id)) members.set(material_id,new Set());
      members.get(material_id).add(question_id);
    }
    const index={group,members};
    materialBySubject.set(subject,index);
    return index;
  }

  function select(opt, max, sources=[], memberIds=null) {
    const {subject, smart}=opt;
    const info=inspect();
    // 目录节点已绑定同科目的可练题号，题号查询仍逐行验证卷、年份、题型及难度。
    if (memberIds) {
      if (!memberIds.length) return [];
      opt={...opt,group:'',sub:''};
    }
    const engine=(opt.group || smart) ? practice : tiku;
    if (opt.group && subject==='事业编·综应') {
      const node=FENBI_ZY_TREE.find(g=>g.group===opt.group);
      opt.leaves=node?.subs.filter(s=>!opt.sub||opt.sub==='全部'||s.name===opt.sub).flatMap(s=>s.leaves) || [];
    }
    const sourceOf = paper=>sources.find(s=>s.test(paper.category))?.id || 'other';
    const allowed = directory(subject).filter(p=>paperMatches(p,opt) && (!opt.perSource ||
      (sourceOf(p)!=='other' && opt.perSource[sourceOf(p)]!==false)));
    const papers=new Map(allowed.map(p=>[p.id,p]));
    if (!papers.size) return [];
    const eligible = q => papers.has(q.paperId) && !tiku.blockedIds?.has(q.questionId) &&
      (!opt.materialOnly || !(members.get(group.get(q.questionId))?.size>1)) &&
      (!opt.types.length || opt.types.includes(+q.type)) &&
      (!opt.template || !opt.chapters.length || moduleIndex(q,opt.template)>=0);
    const {group,members}=materialIndex(subject);
    const candidates=new Map(), expanded=new Set(), invalid=new Set();
    const sorted=shuffled(allowed);
    if (opt.category) sorted.sort((a,b)=>Number(b.category===opt.category)-Number(a.category===opt.category));
    const target=Math.min(opt.count,max);
    const take=Math.min(480,Math.max(40,target*(smart?5:3)));
    const smartSubject = smart && opt.template;
    const batches=memberIds ? chunks(shuffled(memberIds),240) : chunks(sorted.map(p=>p.id), opt.keypoint || opt.group || opt.chapters.length || opt.types[0]>1 ? 320 : (smart?65:27));
    let answer=[];
    for (const [attempt,paperIds] of batches.entries()) {
      const rows=memberIds ? shuffled(fetchMeta(engine,'questionId',paperIds,opt,info)) :
        fetchMeta(engine,'paperId',paperIds,opt,info,take);
      const newGroups=new Set();
      for (const row of rows) {
        if (!eligible(row) || candidates.has(row.questionId) || invalid.has(row.questionId)) continue;
        candidates.set(row.questionId,row);
        const gid=group.get(row.questionId);
        if (gid!=null && !expanded.has(gid)) newGroups.add(gid);
      }
      const missing=[];
      for(const gid of newGroups) {
        expanded.add(gid);
        for(const id of members.get(gid)) if (!candidates.has(id)) missing.push(id);
      }
      for (const ids of chunks(missing,320)) {
        for (const row of fetchMeta(engine,'questionId',ids,opt,info)) {
          if (eligible(row) && !candidates.has(row.questionId)) candidates.set(row.questionId,row);
        }
      }
      if (!rows.length && !candidates.size) continue;
      if (smartSubject && attempt<2 && attempt+1<batches.length && candidates.size<take*2) continue;
      // 每次失败至少移除一个无效题号，候选耗尽即退出；稀缺题型不依赖随机重试次数。
      for (;;) {
        const excluded=invalid.size;
        const units=[], seen=new Set();
        for(const row of candidates.values()) {
          const gid=group.get(row.questionId);
          if (gid!=null && seen.has(gid)) continue;
          if (gid!=null) seen.add(gid);
          const ids = gid==null ? [row.questionId] : [...members.get(gid)].sort((a,b)=>a-b);
          if (ids.some(id=>!candidates.has(id) || invalid.has(id))) continue;
          const items=ids.map(id=>candidates.get(id));
          units.push({gid,rows:items,moduleIndex:moduleIndex(items[0],opt.template)});
        }
        const ordered=shuffled(units);
        if(opt.weak?.length && !opt.template) ordered.sort((a,b)=>Number(opt.weak.includes(b.rows[0].chapter))-Number(opt.weak.includes(a.rows[0].chapter)));
        const selected=fitGroups(preferModules(ordered,opt),target,max);
        if (smartSubject) selected.sort((a,b)=>(a.moduleIndex-b.moduleIndex)||((a.order??99)-(b.order??99)));
        const ids=selected.flatMap(g=>g.rows.map(r=>r.id));
        if (!ids.length) break;
        const found=new Map();
        for (const batch of chunks(ids,50)) {
          const rows=tiku.all('SELECT q.* FROM questions q WHERE q.id IN ('+marks(batch)+')',...batch);
          for (const row of rows) found.set(row.id,tiku.resolveRow?.(row) || row);
        }
        const groups=selected.map(g=>g.gid).filter(gid=>gid!=null);
        const materials=new Map();
        if(groups.length) for(const mat of practice.all('SELECT material_id,content FROM q_materials WHERE subject=? AND material_id IN ('+marks(groups)+')',subject,...groups)) materials.set(mat.material_id,mat.content);
        let reject=false;
        const result=[];
        for (const unit of selected) {
          for (const [idx,row] of unit.rows.entries()) {
            const item=found.get(row.id);
            if (!item || item.questionId!==row.questionId || item.paperId!==row.paperId || Number(item.q_bad)===1 ||
                (!isEssay(subject) || opt.types.length || smart) && !isGradable(item)) {
              invalid.add(row.questionId);reject=true;continue;
            }
            const paper=papers.get(row.paperId);
            const q=serialize({...item,paperName:paper.name});
            Object.assign(q,{subject,groupId:unit.gid??null,groupIndex:idx,groupTotal:unit.rows.length,
              material:q.material || materials.get(unit.gid) || null});
            if(smart) { q.module=opt.template?.[unit.moduleIndex]?.name || row.module || row.chapter || '未分类'; q.sourceId=sourceOf(paper); }
            result.push(q);
          }
        }
        if (reject) { if (invalid.size===excluded) break; continue; }
        if(result.length>answer.length) answer=result;
        if(answer.length>=target) return answer;
        break;
      }
    }
    return answer;
  }
  return {select,inspect};
}
