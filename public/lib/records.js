// 原始作答只追加。当天做题量、错题本与卷面完成度分别从事件计算，不覆盖作答。
import {classifySource} from './local-queries.js';

export function localDay(ts) {
  if (typeof ts==='string' && /^\d{4}-\d{2}-\d{2}(?: |$)/.test(ts)) return ts.slice(0,10);
  const d=ts instanceof Date ? ts : new Date(ts);
  if (!Number.isFinite(d.getTime())) return '';
  const pad=n=>String(n).padStart(2,'0');
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
}
const when=row=>Number(row.created_at)||Date.parse(String(row.created_at||'').replace(' ','T'))||0;
const seq=row=>Number(row.event_order)||Number(row.id)||0;
const compare=(a,b)=>when(a)-when(b) || seq(a)-seq(b);
const answered=r=>r.is_correct===1 || r.is_correct===0;
const day=r=>r.local_day||localDay(r.created_at);
export function prepareRecords(tiku,items,now=Date.now()) {
  if(!Array.isArray(items) || !items.length || items.length>200)throw Error('每批须提交 1 至 200 道题');
  const ids=new Set();
  const attempts=new Set();
  for (const item of items) {
    if (!item || !/^(?:custom-)?[1-9]\d*$/.test(String(item.questionId))) throw Error('缺少有效题号');
    if (!String(item.questionId).startsWith('custom-')) {
      if (!Number.isSafeInteger(Number(item.questionId)))throw Error('题号无效');
      ids.add(+item.questionId);
    }
    if(item.paperId!=null && (!Number.isSafeInteger(+item.paperId) || +item.paperId<0)) throw Error('卷号无效');
    if(item.correct!=null && ![true,false,0,1].includes(item.correct))throw Error('作答结果无效');
    if(item.attemptId!=null) {
      if(typeof item.attemptId!=='string' || !/^[\w.:-]{1,160}$/.test(item.attemptId) || attempts.has(item.attemptId)) throw Error('作答标识重复或无效');
      attempts.add(item.attemptId);
    }
  }
  const sources=new Map();
  const list=[...ids];
  for(let i=0;i<list.length;i+=100) {
    const part=list.slice(i,i+100);
    for (const q of tiku.all('SELECT q.questionId,q.paperId,q.chapter,p.subjectName FROM questions q JOIN papers p ON p.id=q.paperId WHERE q.questionId IN ('+part.map(()=>'?').join(',')+') ORDER BY q.id',...part)) {
      if(!sources.has(+q.questionId)) sources.set(+q.questionId,[]);
      sources.get(+q.questionId).push(q);
    }
  }
  return items.map(item=>{
    const {questionId,subject,chapter,type,selected,correct,costMs,diff,paperId,attemptId}=item;
    const matches=sources.get(+questionId)||[];
    const source=Number(paperId) ? matches.find(q=>q.paperId===+paperId) : matches.find(q=>q.subjectName===subject)||matches[0];
    if (matches.length && +paperId && !source) throw Error('题号与试卷不匹配');
    const cls=classifySource(questionId,{question:()=>source});
    const qid=String(questionId).startsWith('custom-')?String(questionId):Number(questionId);
    return {question_id:qid,paper_id:Number(paperId)||cls.paperId||null,subject:source?.subjectName||subject||'',
      chapter:source?.chapter||chapter||'',question_type:type??null,selected:selected??null,is_correct:correct==null?null:(correct?1:0),
      cost_ms:costMs??null,difficulty:diff??null,group_key:cls.groupKey,sub_key:cls.subKey,
      created_at:now,local_day:localDay(now),archived:0,fix_days:item.autoDrop===false?3:1,
      ...(attemptId?{attempt_id:attemptId,id:'attempt:'+attemptId}:{})};
  });
}
function choice(r){
  let v=r.selected;
  if(typeof v==='string')try{v=JSON.parse(v);}catch{}
  return JSON.stringify(Array.isArray(v)?v.map(String).sort():v??null);
}
export function sameAnswer(a,b){
  return String(a.question_id)===String(b.question_id) && Number(a.paper_id)===Number(b.paper_id)
    && a.is_correct===b.is_correct && choice(a)===choice(b);
}
// 没有提交标识的旧客户端仍按“同卷同日、连续相同正确答案”去重。不会覆盖中间的错误事件。
export function alreadySaved(row,rows) {
  if(row.attempt_id) {
    const existing=rows.find(r=>r.attempt_id===row.attempt_id || r.id===row.id);
    if(existing && !sameAnswer(row,existing))throw Error('同一个作答标识对应了不同答案，请刷新后重试');
    return !!existing;
  }
  if(row.is_correct!==1) return false;
  let latest;
  for(const r of rows) if(String(row.question_id)===String(r.question_id) && Number(row.paper_id)===Number(r.paper_id)
      && day(row)===day(r) && answered(r) && (!latest || compare(r,latest)>=0)) latest=r;
  return !!latest && sameAnswer(row,latest);
}

export async function readEvents(store) {
  return store.recordSnapshot ? store.recordSnapshot() : store.getAll('records');
}
export function visibleWrong(rows,keepFixed) {
  const states=new Map();
  for(const r of rows) {
    if(r.question_id==null || r.is_correct!==0)continue;
    const id=String(r.question_id);
    const prev=states.get(id)?.wrong;
    if(!prev || compare(r,prev)>=0)states.set(id,{wrong:r});
  }
  for(const r of rows) {
    if(r.is_correct!==1)continue;
    const state=states.get(String(r.question_id));
    if(!state || compare(r,state.wrong)<=0)continue;
    if(!state.last || compare(r,state.last)>0)state.last=r;
    if(keepFixed!==false && !(state.days?.size>=3)) {
      const d=day(r);
      if(d) (state.days || (state.days = new Set())).add(d);
    }
  }
  const output=[];
  for(const {wrong,days,last} of states.values()) {
    if(Number(wrong.archived))continue;
    const keep=keepFixed ?? (last?.fix_days===3);
    if(!last || (keep && (days?.size||0)<3)) output.push(wrong);
  }
  return output.sort((a,b)=>compare(b,a));
}

export function latestBy(rows,key) {
  const unique=new Map();
  for (const r of rows) {
    if (r.question_id==null || !answered(r))continue;
    const id=key(r),prev=unique.get(id);
    if(!prev || compare(r,prev)>=0)unique.set(id,r);
  }
  return [...unique.values()];
}
export function byPaper(rows,include=()=>true) {
  const out={};
  for (const r of latestBy(rows,r=>r.paper_id+'|'+r.question_id)){
    if(!+r.paper_id || !include(r))continue;
    const e=out[r.paper_id] || (out[r.paper_id] = {n:0,ok:0,last:0});
    e.n++;e.ok+=r.is_correct;
    e.last=Math.max(e.last,when(r));
  }
  return out;
}
export function summary(rows,{subject,days,from,to,keepFixed}={}) {
  const cutoff=new Date();
  if(+days>0)cutoff.setDate(cutoff.getDate()-(+days-1));
  const start=+days>0?localDay(cutoff):from;
  const selected=r=>(!subject || subject===r.subject)&&(!start || day(r)>=start)&&(!to || day(r)<=to);
  const events=rows.filter(selected);
  const graded=events.filter(answered);
  const correct=graded.reduce((n,r)=>n+r.is_correct,0);
  const wrong=visibleWrong(rows,keepFixed).filter(selected).length;
  const chapters=new Map(),dates=new Map();
  for(const r of graded) {
    const chapter=r.chapter||'未分类';
    const e=chapters.get(chapter)||{chapter,c:0,ok:0};
    e.c++;e.ok+=r.is_correct;
    chapters.set(chapter,e);
  }
  for(const r of latestBy(graded,r=>day(r)+'|'+r.question_id)){
    const d=day(r);
    if(!d)continue;
    const e=dates.get(d)||{d,c:0,ok:0};
    e.c++;e.ok+=r.is_correct;
    dates.set(d,e);
  }
  const daily=[...dates.values()].sort((a,b)=>b.d.localeCompare(a.d));
  const beginning=new Date();
  beginning.setDate(beginning.getDate()-6);
  const last7=daily.filter(e=>e.d>=localDay(beginning)&&e.d<=localDay(Date.now())).reverse();
  return {total:events.length,correct,wrong,rate:graded.length?Math.round(100*correct/graded.length):0,
    byChapter:[...chapters.values()].sort((a,b)=>b.c-a.c),last7,daily};
}
