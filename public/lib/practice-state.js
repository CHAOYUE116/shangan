import { fitGroups } from './selection.js';

export function wholeGroups(list) {
  const groups = new Map();
  for (const q of list || []) {
    const key = q.groupId == null ? 'q'+q.id : 'g'+q.groupId;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(q);
  }
  return [...groups.values()].filter(rows => !rows[0].groupTotal || rows.length===rows[0].groupTotal);
}
export function withinLimit(groups,n) {
  return fitGroups(groups.map(rows=>({rows})),n).flatMap(unit=>unit.rows);
}

// 每个测评模块优先取 2 易、3 中、1 难。若材料跨越配额，用同一模块的完整题组补齐。
export const diagnosticPlan = [['easy',2],['balanced',3],['hard',1]];
export function chooseDiagnosticGroup(buckets, taken) {
  const seen=new Set(taken);
  const preferred=[],reserve=[];
  for (const [band,quota] of [...diagnosticPlan,['random',0]]) {
    let room=quota;
    for (const rows of wholeGroups(buckets[band])) {
      if (rows.some(q=>seen.has(String(q.id)))) continue;
      for (const q of rows) seen.add(String(q.id));
      if (rows.length<=room) { preferred.push(rows);room-=rows.length; }
      else reserve.push(rows);
    }
  }
  return withinLimit([...preferred,...reserve],6);
}

// 所有计时以毫秒记录。逐题用时只计前台，限时考试按同一个绝对截止时间交卷。
export const selectedIndices = source => {
  const values = Array.isArray(source) ? source : source == null ? [] : [source];
  return [...new Set(values.filter(v => typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v)))
    .map(Number).filter(value => Number.isSafeInteger(value) && value >= 0))];
};

export function remainingSeconds(p, now = Date.now()) {
  return p.deadline ? Math.max(0, Math.ceil((p.deadline - now) / 1000)) : Number(p.remaining) || 0;
}

export function settleTime(p, now = Date.now(), pause = false) {
  if (!p.open) return;
  const end = p.exam && p.deadline ? Math.min(p.deadline, now) : now;
  const elapsed = p.qStart ? Math.max(0, end - p.qStart) : 0;
  p.qStart = pause ? 0 : now;
  if (!p.qCost) p.qCost = {};
  p.qCost[p.idx] = (Number(p.qCost[p.idx]) || 0) + elapsed;
  if (p.exam) p.remaining = remainingSeconds(p, now);
}

export function serializeSession(p) {
  return {
    ts:Date.now(), title:p.title, subject:p.subject, kind:p.kind, kp:p.kp,
    ids:p.qs.map(q=>q.id), paperIds:p.qs.map(q=>q.paperId ?? null),
    // 卷内原始章节可能与目录归类不同。续答测评时仍按开始时抽取的模块出报告。
    diagChapters:p.kind==='diag' ? p.qs.map(q=>q.chapter) : undefined,
    idx:p.idx, answers:p.answers || {}, elapsed:p.elapsed,
    exam:!!p.exam, remaining:p.remaining || 0, limitSec:p.limitSec || 0, deadline:p.deadline || 0,
    flagged:p.flagged || {}, qCost:p.qCost || {}, paperId:p.paperId || 0,
    paperYear:p.paperYear || 0, paperRegion:p.paperRegion || '',
    submissionId:p.submissionId, recorded:p.recorded, reviewUpdated:p.reviewUpdated || {},
  };
}

export function readSessions(raw) {
  if (!raw) return [];
  const first = JSON.parse(raw);
  const {otherSessions = [], ...main} = first;
  if (!Array.isArray(otherSessions)) throw Error('无法读取其他练习');
  const ids = new Set();
  return [main, ...otherSessions].map(s => {
    if (!s || !Array.isArray(s.ids) || !s.ids.length || s.otherSessions !== undefined) throw Error('练习进度不完整');
    // 很早的备份没有 submissionId。根据未修改的断点生成稳定标识，仅读取时不写库。
    const id = String(s.submissionId || ('legacy-' + (Number(s.ts)||0) + '-' + s.ids.length + '-' + s.ids[0]));
    if (ids.has(id)) throw Error('重复的练习标识');
    ids.add(id);
    return {...s, submissionId:id};
  });
}

export function writeSession(storage, key, id, next) {
  const all = readSessions(storage.getItem(key));
  const keep = all.filter(s=>s.submissionId!==id);
  if (next) keep.unshift(next);
  else if (keep.length===all.length) return;
  // 保留原键和最近一份练习的旧格式。一次 setItem 原子切换整组进度，写满时原值仍在。
  if (!keep.length) storage.removeItem(key);
  else {
    const [first,...otherSessions]=keep;
    storage.setItem(key, JSON.stringify(otherSessions.length ? {...first,otherSessions} : first));
  }
}

export function archiveExam(p, right, used, flagged) {
  const modules = new Map();
  const items = p.qs.map((q,i) => {
    const a = p.answers[i];
    const ch = q.chapter || '未分类';
    const mod = modules.get(ch) || { name:ch,total:0,right:0 };
    const sel = selectedIndices(a?.selected);
    const ans = selectedIndices(a?.feedback?.correct ?? q.answerIndex);
    const ok = a?.feedback ? a.feedback.ok : false;
    if (ok != null) {
      mod.total++;
      if (ok === true) mod.right++;
      modules.set(ch,mod);
    }
    return { id:q.id,paperId:q.paperId ?? null,ch,sel,ans,ok,cost:Number(p.qCost?.[i]) || 0 };
  });
  return {
    version:2, submissionId:p.submissionId, ts:Date.now(),
    title:p.title,subject:p.subject,right,total:items.filter(it => it.ok != null).length,used,
    unscored:items.filter(it => it.ok == null).length,
    kind:p.paperId ? '整卷' : '随机', year:p.paperYear || 0,region:p.paperRegion || '',
    flagged,items,mods:[...modules.values()],
  };
}

export function restoreExamItems(rec, questions, isMulti) {
  const items = [], costs = [], flagged = [];
  rec.items.forEach((it,i) => {
    const q = questions[i];
    if (!q || String(q.id) !== String(it.id) || (it.paperId && String(it.paperId) !== String(q.paperId))) return;
    const selected = selectedIndices(it.sel);
    const correct = selectedIndices(it.ans ?? q.answerIndex);
    // v1 将多个下标转换成 Number，序列化时成为 null。不能凭空恢复旧选择。
    const lost = !rec.version && it.sel == null && isMulti(q);
    const feedback = { ok:it.ok ?? null, correct, selected };
    if (rec.flagged?.includes(i)) flagged.push(items.length);
    costs.push(Number(it.cost) || 0);
    items.push({q, a:{selected,confirmed:true,feedback,lost}, number:i+1});
  });
  return {items, costs, flagged, missing:rec.items.length-items.length};
}

// 请求句柄只在内存里有效，绝不写进断点。继续同一场考试时也要创建新的集合。
export function questionTasks(p) {
  const jobs = new Map();
  return {
    pending(index) { return jobs.get(index)?.kind; },
    start(kind) {
      const { idx, qs, answers } = p;
      const q = qs[idx];
      if (!p.open || !q || jobs.has(idx)) return null;
      const controller = new AbortController();
      const valid = () => p.open && p.qs === qs && qs[idx] === q && p.answers === answers &&
        jobs.get(idx) === task && !controller.signal.aborted;
      const task = {
        kind, idx, q, signal: controller.signal, valid,
        visible: () => valid() && p.idx === idx,
        answer: () => answers[idx] || {},
        patch(fields) { if (valid()) answers[idx] = { ...answers[idx], ...fields }; },
        finish() { if (valid()) jobs.delete(idx); },
        cancel() { jobs.delete(idx); controller.abort(); },
      };
      jobs.set(idx, task);
      return task;
    },
    cancelAll() { for (const task of jobs.values()) task.cancel(); },
  };
}
