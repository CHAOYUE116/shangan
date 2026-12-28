// 纯函数模块。合并必须先固定目标批次和题号，再计算依赖这些题号的记录、笔记和偏好。
const SECTIONS = { records:'records', favorites:'favorites', notes:'notes', essays:'essays',
  customBatches:'batches', customQuestions:'questions', skills:'skills', agents:'agents', prefs:'prefs' };
const batchKey = b => JSON.stringify([String(b.name || '').trim(), b.subject || '']);
const nextId = list => list.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1;
function essayKey({ id, ...content }) { return JSON.stringify(content); }

function mapCustom(current, data, plans) {
  const batches = new Map(), questions = new Map();
  let batchSeq = nextId(current.customBatches || []);
  let questionSeq = nextId(current.customQuestions || []);
  const batchByKey = new Map((current.customBatches || []).map(b => [batchKey(b),Number(b.id)]));
  const questionByKey = new Map((current.customQuestions || []).map(q => [q.batch_id + '|' + questionHash(q), Number(q.id)]));
  for (const b of data.customBatches || []) {
    const key = batchKey(b);
    if (!batchByKey.has(key)) {
      batchByKey.set(key, batchSeq);
      plans.batches.rows.push({ ...b, id: batchSeq++ });
      plans.batches.add++;
    } else plans.batches.skip++;
    batches.set(Number(b.id), batchByKey.get(key));
  }
  for (const q of data.customQuestions || []) {
    const bid = batches.get(Number(q.batch_id));
    if (bid == null) { plans.questions.skip++; continue; }
    const key = bid + '|' + questionHash(q);
    if (!questionByKey.has(key)) {
      questionByKey.set(key, questionSeq);
      plans.questions.rows.push({ ...q, batch_id: bid, id: questionSeq++ });
      plans.questions.add++;
    } else plans.questions.skip++;
    questions.set(Number(q.id), questionByKey.get(key));
  }
  return { batches, questions };
}

function remapReferences(data, { batches, questions }) {
  const ref = id => {
    const match = typeof id === 'string' && /^custom-(\d+)$/.exec(id);
    return match && questions.has(+match[1]) ? 'custom-' + questions.get(+match[1]) : id;
  };
  function visit(v, key) {
    if (Array.isArray(v)) return v.map(entry => visit(entry, key));
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k,value]) => [ref(k), visit(value, k)]));
    }
    if (['batchId','batch_id'].includes(key)) return batches.get(Number(v)) ?? v;
    return ['id','ids','questionId','question_id','qid','wrongIds','lastWrongIds'].includes(key) ? ref(v) : v;
  }
  const next = { ...data, prefs: {} };
  for (const name of ['records','favorites','notes','essays']) {
    next[name] = (data[name] || []).map(row => visit(row, ''));
  }
  for (const [name, value] of Object.entries(data.prefs || {})) {
    const dest = name.replace(/^(custom_bank_(?:mode|count):)(\d+)$/, (_, prefix, id) => prefix + (batches.get(+id) ?? id));
    try { next.prefs[dest] = JSON.stringify(visit(JSON.parse(value), '')); }
    catch { next.prefs[dest] = value; }
  }
  return next;
}

// 合并优先保留本机设置；历史按场次去重，复习队列仅补缺项。
function mergeHistory(key, before, incoming) {
  try {
    const old = JSON.parse(before), next = JSON.parse(incoming);
    if (key === 'sg_exam_history_v1' && Array.isArray(old) && Array.isArray(next)) {
      const seen = new Set(old.map(row => row.ts));
      const add = next.filter(row => row?.ts && !seen.has(row.ts));
      return add.length ? JSON.stringify([...old,...add].sort((a,b) => a.ts-b.ts)) : null;
    }
    if (key === 'sg_review_v1' && old && next && !Array.isArray(old) && !Array.isArray(next)) {
      return JSON.stringify({ ...next, ...old });
    }
  } catch { /* 本机已有设置不被损坏的旧偏好覆盖 */ }
  return null;
}

/** 新版按提交标识识别重试，兼容旧备份的秒级去重键。 */
export function recordKey(r) {
  if(r.attempt_id) return 'attempt:'+r.attempt_id;
  return `${r.question_id}|${r.paper_id ?? ''}|${Math.floor((Number(r.created_at) || 0) / 1000)}`;
}

/** 自定义题内容指纹（不含 id/batch_id） */
export function questionHash(q) {
  return JSON.stringify([q.prompt || '', q.material || '', q.answer || '', q.answer_index ?? null,
    q.options || [], q.images || [], q.analysis || '']);
}

function noteTime(n) {
  const v = Number(n && (n.updated_at || n.created_at));
  return Number.isFinite(v) ? v : 0;
}

/**
 * 计算导入计划（纯函数，便于单测）。
 * @param {{records:Array, favorites:Array, notes:Array, customBatches:Array, customQuestions:Array}} current
 * @param {object} data 备份里的 data
 */
export function buildPlan(current, data, mode = 'merge') {
  const plans = {
    records: { rows: [], add: 0, skip: 0 },
    essays: { rows: [], add: 0, skip: 0 },
    favorites: { rows: [], add: 0, skip: 0 },
    notes: { rows: [], add: 0, update: 0, skip: 0 },
    batches: { rows: [], add: 0, skip: 0 },
    questions: { rows: [], add: 0, skip: 0 },
    skills: { rows: [], add: 0, skip: 0 },
    agents: { rows: [], add: 0, skip: 0 },
    prefs: { rows: [], add: 0, skip: 0 },
  };

  if (mode === 'replace') {
    // 覆盖和撤销是逐行恢复，不按业务键去重，稀疏主键以及同秒作答必须原样保留。
    for (const [key, target] of Object.entries(SECTIONS)) {
      const rows = key === 'prefs' ? Object.entries(data.prefs || {}) : (data[key] || []).map(row => ({ ...row }));
      Object.assign(plans[target], { rows, add: rows.length });
    }
    return plans;
  }
  const maps = mapCustom(current, data, plans);
  data = remapReferences(data, maps);
  const used = new Set((current.records || []).map(r => r.id));
  const recSeen = new Set((current.records || []).map(recordKey));
  for (const r of data.records || []) {
    if (!r || r.question_id == null) { plans.records.skip++; continue; }
    const k = recordKey(r);
    if (recSeen.has(k)) { plans.records.skip++; continue; }
    recSeen.add(k);
    const copy = { ...r };
    if (used.has(copy.id)) delete copy.id;
    if (copy.id != null) used.add(copy.id);
    plans.records.rows.push(copy);
    plans.records.add++;
  }

  // 收藏（一题一条）
  const favSeen = new Set((current.favorites || []).map((f) => String(f.question_id)));
  for (const f of data.favorites || []) {
    if (!f || f.question_id == null) { plans.favorites.skip++; continue; }
    const k = String(f.question_id);
    if (favSeen.has(k)) { plans.favorites.skip++; continue; }
    favSeen.add(k);
    plans.favorites.rows.push(f);
    plans.favorites.add++;
  }

  // 笔记（一题一条，较新的 updated_at 覆盖）
  const noteMap = new Map((current.notes || []).map((n) => [String(n.question_id), n]));
  for (const n of data.notes || []) {
    if (!n || n.question_id == null) { plans.notes.skip++; continue; }
    const k = String(n.question_id);
    const old = noteMap.get(k);
    if (!old) {
      noteMap.set(k, n);
      plans.notes.rows.push(n);
      plans.notes.add++;
    } else if (noteTime(n) > noteTime(old)) {
      noteMap.set(k, n);
      plans.notes.rows.push(n);
      plans.notes.update++;
    } else {
      plans.notes.skip++;
    }
  }

  // 自定义题库：批次按 name+subject 匹配；题目按内容指纹去重
  const essayIds = new Map((current.essays || []).map(e => [e.id, e]));
  const essaySeen = new Set((current.essays || []).map(essayKey));
  for (const item of data.essays || []) {
    const k = essayKey(item);
    if (essaySeen.has(k)) { plans.essays.skip++; continue; }
    essaySeen.add(k);
    const row = { ...item };
    if (essayIds.has(row.id)) delete row.id;
    if (row.id != null) essayIds.set(row.id, row);
    plans.essays.rows.push(row);
    plans.essays.add++;
  }

  const skillSeen = new Set((current.skills || []).map((s) => String(s.name)));
  for (const s of data.skills || []) {
    if (!s || !s.name) { plans.skills.skip++; continue; }
    const k = String(s.name);
    if (skillSeen.has(k)) { plans.skills.skip++; continue; }
    skillSeen.add(k);
    plans.skills.rows.push(s);
    plans.skills.add++;
  }

  // 智能体（按 id，保留本机配置与 key）
  const agentSeen = new Set((current.agents || []).map((a) => String(a.id)));
  for (const a of data.agents || []) {
    if (!a || a.id == null) { plans.agents.skip++; continue; }
    const k = String(a.id);
    if (agentSeen.has(k)) { plans.agents.skip++; continue; }
    agentSeen.add(k);
    plans.agents.rows.push(a);
    plans.agents.add++;
  }

  // 偏好设置
  const prefMap = current.prefs || {};
  for (const [k, v] of Object.entries(data.prefs || {})) {
    if (Object.prototype.hasOwnProperty.call(prefMap, k)) {
      const merged = mergeHistory(k, prefMap[k], v);
      if (merged != null && merged !== prefMap[k]) {
        plans.prefs.rows.push([k,merged]);
        plans.prefs.add++;
      } else plans.prefs.skip++;
      continue;
    }
    plans.prefs.rows.push([k, v]);
    plans.prefs.add++;
  }

  return plans;
}
