/**
 * public/local-api.js — App 版离线数据层（阶段 2 交付）
 *
 * 在浏览器/WebView 中提供与 server.mjs 等价的查询/记录接口：
 *   查询面  —— 复用 lib/local-queries.mjs（SQL 与 server 逐字段对齐，本文件仅注入引擎适配器）
 *   记录面  —— 收藏/做题记录/错题本/统计（存储适配器；IndexedDB 实现在阶段 3，本文件定义接口 + 纯函数聚合）
 *   图片    —— images.db 公式图查询 + 真图形缓存接口
 *
 * 引擎适配器（调用方按运行环境注入其一）：
 *   - node：node:sqlite（开发/测试，见 test-local-api.mjs）
 *   - App：CapacitorSQLite 插件（阶段 5）
 *   - 浏览器调试：sql.js + gz 资源
 * 记录存储适配器（阶段 3 提供 IndexedDB 实现）：
 *   store.getAll(kind) / store.put(kind, row) / store.deleteBy(kind, key, value)
 *   kind ∈ 'records' | 'favorites'
 */

import {selectedIndices,checkAnswer,optionsOf} from './lib/grading.js';
import { createLocalApi, classifySource, SOURCE_GROUPS, sourceGroupName, readQuestionRow } from './lib/local-queries.js';
import {alreadySaved,latestBy,prepareRecords,summary,visibleWrong,readEvents} from './lib/records.js';
import {currentCounts,unpack} from './lib/catalog.js';
import { createIdbStore } from './idb-store.js';

// ---------- 展示工具 ----------
/** App 端时间戳 → 'YYYY-MM-DD HH:mm'（与 server 端 SQLite datetime 字符串展示一致；非时间戳原样返回） */
function fmtDT(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return String(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------- 来源归档（与 server classifySource 同构，双端同步维护） ----------
/** 题目来源分类：内置题查 tiku（questions JOIN papers），custom- 前缀题直接归「自定义题库」 */
function classifyLocal(store, tiku, questionId) {
  return classifySource(questionId, {
    question(id) {
      return tiku.get(
        'SELECT q.paperId, q.chapter, p.subjectName FROM questions q JOIN papers p ON p.id = q.paperId WHERE q.questionId = ? LIMIT 1',
        id
      ) || null;
    },
  });
}

/** 分组总览组装（与 server buildSourceGroups 同构）：固定 5 大模块 + 未分类（仅 >0 时） */
function buildLocalGroups(rows) {
  const totals = new Map();
  const subs = new Map();
  for (const r of rows) {
    const g = r.group_key || '';
    const s = r.sub_key || '';
    totals.set(g, (totals.get(g) || 0) + 1);
    if (!subs.has(g)) subs.set(g, new Map());
    subs.get(g).set(s, (subs.get(g).get(s) || 0) + 1);
  }
  const list = SOURCE_GROUPS.filter((g) => g.key !== '').map(({ key, name }) => {
    const sm = subs.get(key) || new Map();
    return {
      key, name, count: totals.get(key) || 0,
      subs: [...sm.entries()].map(([k, c]) => ({ key: k, name: k || '未分类', count: c })).sort((a, b) => b.count - a.count),
    };
  });
  const unclassified = totals.get('') || 0;
  if (unclassified > 0) list.push({ key: '', name: '未分类', count: unclassified, subs: [] });
  return list;
}

// ---------- 统计聚合（纯函数，可单测） ----------
/**
 * 由本地做题记录聚合统计。
 * @param {Array} records [{ question_id, subject, chapter, is_correct }]
 * @param {object} tiku 题库引擎（聚合申论/综应索引子项 done 时需查 question_categories）
 * @returns {{ doneBySubject: Map, chapterStats: Map, subStats: Map, catStats: Map }}
 */
export function aggregateStats(records,tiku,stats={}) {
  for (const key of ['doneIds','doneBySubject','chapterStats','subStats','catStats','last','available']) if (!stats[key]) stats[key] = new Map();
  const child=(parent,k,create=()=>new Map())=>{
    if(!parent.has(k))parent.set(k,create());
    return parent.get(k);
  };
  const index=currentCounts()?.catalog;
  const changes=new Map();
  for(const r of latestBy(records,r=>r.subject+'|'+r.question_id)) {
    if(!r.subject)continue;
    const qid=Number(r.question_id);
    const key=r.subject+'|'+r.question_id;
    if(index?.available[r.subject] && !String(r.question_id).startsWith('custom-')) {
      const allowed=child(stats.available,r.subject,()=>new Set(unpack(index.available[r.subject])));
      if(!allowed.has(qid))continue;
    }
    const prev=stats.last.get(key);
    const d={n:prev?0:1,ok:r.is_correct-(prev?.is_correct||0),subject:r.subject};
    stats.last.set(key,{chapter:r.chapter,is_correct:r.is_correct});
    const ids=child(stats.doneIds,r.subject,()=>new Set());
    ids.add(Number.isFinite(qid)?qid:r.question_id);
    stats.doneBySubject.set(r.subject,ids.size);
    const byChapter=child(stats.chapterStats,r.subject);
    if(prev?.chapter && prev.chapter!==r.chapter){
      const old=byChapter.get(prev.chapter);
      if(old){old.c--;old.ok-=prev.is_correct;if(!old.c)byChapter.delete(prev.chapter);}
    }
    if(r.chapter) {
      const cur=child(byChapter,r.chapter,()=>({c:0,ok:0}));
      if(prev?.chapter===r.chapter) cur.ok+=d.ok;
      else {cur.c++;cur.ok+=r.is_correct;}
    }
    if(Number.isFinite(qid)&&(d.n||d.ok)) child(changes,qid).set(r.subject,d);
  }
  if(!tiku)return stats;
  const ids=[...changes.keys()];
  for(let i=0;i<ids.length;i+=400) {
    const part=ids.slice(i,i+400);
    const rows=tiku.all('SELECT DISTINCT question_id,subject,category,sub FROM question_categories WHERE question_id IN ('+part.map(()=>'?').join(',')+')',...part);
    for(const qc of rows) {
      const d=changes.get(+qc.question_id)?.get(qc.subject);
      if(!d) continue;
      const key=qc.category+'|'+(qc.sub||'');
      const sub=child(stats.subStats,qc.subject);
      sub.set(key,(sub.get(key)||0)+d.n);
      const cur=child(child(stats.catStats,qc.subject),key,()=>({c:0,ok:0}));
      cur.c+=d.n;cur.ok+=d.ok;
    }
  }
  return stats;
}

// ---------- 记录层（存储适配器接口） ----------
/** 题目 id → 考点名。两级来源：
 *  1) question_keypoints（粉笔考点树，行测覆盖满、职测只覆盖约三成）
 *  2) question_categories.sub（导入时按章节归一出来的二级分类，职测/申论/综应都覆盖到）
 *  公基两表都没有（它只有 8 个模块），返回空，报告就停在模块这一层。 */
function keypointMapOf(tiku, ids) {
  const list = (ids || []).map(Number).filter((x) => Number.isFinite(x));
  const out = {};
  for (let i = 0; i < list.length; i += 400) {
    const part = list.slice(i, i + 400);
    const ph = part.map(() => '?').join(',');
    for (const r of tiku.all(`SELECT questionId, kpName FROM question_keypoints WHERE questionId IN (${ph}) ORDER BY rank`, ...part)) {
      if (!out[r.questionId]) out[r.questionId] = r.kpName;
    }
    const missing = part.filter((x) => !out[x]);
    if (missing.length) {
      const ph2 = missing.map(() => '?').join(',');
      for (const r of tiku.all(`SELECT question_id, sub FROM question_categories WHERE question_id IN (${ph2}) AND sub IS NOT NULL AND sub <> '' ORDER BY question_id`, ...missing)) {
        if (!out[r.question_id]) out[r.question_id] = r.sub;
      }
    }
  }
  return out;
}

export function createRecordsApi(store,tiku,onChanged) {
  async function addRecords(batch) {
    const rows=prepareRecords(tiku,batch);
    let added;
    if(store.appendRecords) added=await store.appendRecords(rows);
    else {
      // 兼容内存测试和旧适配器。生产 IndexedDB 走上方事务路径。
      const old=await readEvents(store);
      added=[];
      for(const row of rows) if(!alreadySaved(row,old.concat(added))) added.push({...row,event_order:old.length+added.length+1});
      if(added.length && store.putMany) await store.putMany('records',added);
      else for(const row of added) await store.put('records',row);
    }
    if (onChanged && added.length) await onChanged(added);
    return {ok:true,added:added.length,duplicates:rows.length-added.length,
      ...(rows.length===1?{id:added[0]?.id??null,removedFromWrong:rows[0].is_correct===1 && rows[0].fix_days===1}:{})};
  }
  return {
    addRecords,
    async addRecord(row) { return addRecords([row]); },
    /** 收藏列表（与 /api/favorites GET 同构：{list,total,offset,limit,hasMore}；group/sub 按来源归档过滤） */
    async favorites({ limit = 50, offset = 0, group, sub } = {}) {
      let rows = await store.getAll('favorites');
      if (group !== undefined) rows = rows.filter((r) => (r.group_key || '') === group);
      if (sub) rows = rows.filter((r) => (r.sub_key || '') === sub);
      rows.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
      const total = rows.length;
      const page = rows.slice(offset, offset + limit);
      const list = [];
      for (const r of page) {
        // 自定义题：题面从 IndexedDB 取
        let content = null; let type = null;
        if (String(r.question_id).startsWith('custom-')) {
          const all = await store.getAll('custom_questions');
          const cr = all.find((x) => Number(x.id) === Number(String(r.question_id).replace(/^custom-/, '')));
          if (cr) { content = cr.prompt + ((cr.images || []).length ? ' [图]' : ''); type = 'custom'; }
        } else {
          const q = tiku.get('SELECT content, contentHtml, type, answer, answerIndex FROM questions WHERE questionId = ? LIMIT 1', r.question_id);
          content = q?.content ? q.content.slice(0, 80) : (q?.contentHtml ? '（图片题）' : null);
          type = q?.type ?? null;
        }
        list.push({
          questionId: r.question_id,
          subject: r.subject || '',
          chapter: r.chapter || '',
          time: fmtDT(r.created_at),
          content: content ? String(content).slice(0, 80) : null,
          type,
        });
      }
      return { list, total, offset, limit, hasMore: offset + list.length < total };
    },
    /** 收藏添加/取消（与 /api/favorites POST/DELETE 同构；添加时即归档来源） */
    async toggleFavorite(questionId, { subject = '', chapter = '' } = {}) {
      if (questionId == null) throw new Error('缺少 questionId');
      const existing = await store.getAll('favorites');
      const found = existing.some((f) => f.question_id === questionId);
      if (found) await store.deleteBy('favorites', 'question_id', questionId);
      else {
        const cls = classifyLocal(store, tiku, questionId);
        await store.put('favorites', { question_id: questionId, subject, chapter, group_key: cls.groupKey, sub_key: cls.subKey, created_at: Date.now() });
      }
      return { ok: true };
    },
    /** 收藏状态（App 启动时批量预载） */
    async favoriteIds() {
      const rows = await store.getAll('favorites');
      return new Set(rows.map((r) => r.question_id));
    },
    /** 笔记列表（与 /api/notes GET 同构：{list,total,offset,limit,hasMore}；按更新/创建时间倒序；qid 指定时查单条；group/sub 按来源归档过滤） */
    async notes({ limit = 50, offset = 0, qid, group, sub } = {}) {
      let rows = await store.getAll('notes');
      if (qid != null) rows = rows.filter((r) => String(r.question_id) === String(qid));
      if (group !== undefined) rows = rows.filter((r) => (r.group_key || '') === group);
      if (sub) rows = rows.filter((r) => (r.sub_key || '') === sub);
      rows.sort((a, b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
      const total = rows.length;
      const page = rows.slice(offset, offset + limit);
      const list = [];
      for (const r of page) {
        let content = null; let type = null;
        if (String(r.question_id).startsWith('custom-')) {
          const all = await store.getAll('custom_questions');
          const cr = all.find((x) => Number(x.id) === Number(String(r.question_id).replace(/^custom-/, '')));
          if (cr) { content = cr.prompt + ((cr.images || []).length ? ' [图]' : ''); type = 'custom'; }
        } else {
          const q = tiku.get('SELECT content, contentHtml, type, answer, answerIndex FROM questions WHERE questionId = ? LIMIT 1', r.question_id);
          content = q?.content ? q.content.slice(0, 80) : (q?.contentHtml ? '（图片题）' : null);
          type = q?.type ?? null;
        }
        list.push({
          questionId: r.question_id,
          subject: r.subject || '',
          chapter: r.chapter || '',
          note: r.note || '',
          time: fmtDT(r.updated_at || r.created_at),
          content: content ? String(content).slice(0, 80) : null,
          type,
        });
      }
      return { list, total, offset, limit, hasMore: offset + list.length < total };
    },
    /** 笔记添加/修改（与 /api/notes POST 同构；一题一笔记：已存在则更新 note+updated_at；新笔记即归档来源） */
    async upsertNote(questionId, { subject = '', chapter = '', note = '' } = {}) {
      if (questionId == null) throw new Error('缺少 questionId');
      note = String(note || '').trim().slice(0, 500);
      if (!note) throw new Error('笔记内容不能为空');
      const existing = await store.getAll('notes');
      const found = existing.find((f) => String(f.question_id) === String(questionId));
      const now = Date.now();
      if (found) {
        await store.put('notes', { ...found, note, subject, chapter, updated_at: now });
      } else {
        const cls = classifyLocal(store, tiku, questionId);
        await store.put('notes', { question_id: questionId, subject, chapter, note, group_key: cls.groupKey, sub_key: cls.subKey, created_at: now, updated_at: now });
      }
      return { ok: true };
    },
    /** 笔记删除（与 /api/notes DELETE 同构） */
    async deleteNote(questionId) {
      if (questionId == null) throw new Error('缺少 questionId');
      await store.deleteBy('notes', 'question_id', questionId);
      return { ok: true };
    },
    /** 笔记题 id 集合（App 启动时批量预载，供做题页「查看笔记/添加笔记」状态切换） */
    async noteIds() {
      const rows = await store.getAll('notes');
      return new Set(rows.map((r) => String(r.question_id)));
    },
    /**
     * 学情分析用的聚合数据（喂给 AI 用，不含任何题目正文）。
     * 与前端约定：返回 { overall, modules, chapters, difficulty, types, behavior, errors }，
     * meta（考试日期/目标分）由前端补。
     */
    async studyPayload({ days = 21, subject } = {}) {
      const all = await readEvents(store);
      const base = subject ? all.filter((r) => r.subject === subject) : all;
      const now = Date.now();
      const winStart = now - Number(days) * 86400000;
      const rows = base.filter((r) => Number(r.created_at) >= winStart);

      const dayKey = (ts) => {
        const d = new Date(ts);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      };
      const pct = (ok, n) => (n ? Math.round((ok / n) * 100) : 0);
      const secs = (list) => list.map((r) => Number(r.cost_ms) || 0).filter((s) => s > 500 && s < 1800000);
      const median = (a) => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
      const p90 = (a) => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(b.length * 0.9))]; };
      const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);

      const graded = rows.filter((r) => r.is_correct === 1 || r.is_correct === 0);
      const rightN = graded.filter((r) => r.is_correct === 1).length;
      const secList = secs(rows);

      // 每日题数（近 N 天，按日期升序）
      const daily = [];
      for (let i = Number(days) - 1; i >= 0; i--) {
        const k = dayKey(now - i * 86400000);
        daily.push(rows.filter((r) => dayKey(r.created_at) === k).length);
      }
      // 连续天数：从今天往回数（今天没做则从昨天起算）
      let streak = 0;
      for (let i = daily.length - 1; i >= 0; i--) {
        if (daily[i] > 0) streak++;
        else if (i === daily.length - 1) continue;
        else break;
      }
      let longest = 0; let cur = 0;
      for (const n of daily) { if (n > 0) { cur++; longest = Math.max(longest, cur); } else cur = 0; }

      // 模块（chapter）/ 二级（sub_key）
      const agg = (keyOf) => {
        const m = new Map();
        for (const r of rows) {
          const k = keyOf(r) || '未分类';
          const e = m.get(k) || { name: k, n: 0, ok: 0, secs: [] };
          e.n++;
          if (r.is_correct === 1) e.ok++;
          e.secs.push(Number(r.cost_ms) || 0);
          m.set(k, e);
        }
        return [...m.values()];
      };
      const bandRate = (list, lo, hi) => {
        const sub = list.filter((r) => {
          const d = Number(r.difficulty);
          return d >= lo && d <= hi;
        });
        return { 做: sub.length, 正确率: sub.length ? pct(sub.filter((r) => r.is_correct === 1).length, sub.length) : null };
      };

      const modules = agg((r) => r.chapter)
        .filter((x) => x.n > 0)
        .map((x) => {
          const list = rows.filter((r) => (r.chapter || '未分类') === x.name);
          return {
            模块: x.name, 做: x.n, 对: x.ok, 正确率: pct(x.ok, x.n),
            中位用时秒: Math.round(median(x.secs.filter((s) => s > 0)) / 1000),
            用时P90秒: Math.round(p90(x.secs.filter((s) => s > 0)) / 1000),
            易档正确率: bandRate(list, 1, 3).正确率, 中档正确率: bandRate(list, 4, 6).正确率, 难档正确率: bandRate(list, 7, 9).正确率,
          };
        })
        .sort((a, b) => a.正确率 - b.正确率);

      const subs = agg((r) => r.sub_key)
        .filter((x) => x.n >= 8)
        .map((x) => ({ 章节: x.name, 做: x.n, 正确率: pct(x.ok, x.n), 中位用时秒: Math.round(median(x.secs.filter((s) => s > 0)) / 1000) }))
        .sort((a, b) => a.正确率 - b.正确率);

      const TYPE_NAME = { 1: '单选', 2: '多选', 3: '不定项', 5: '判断' };
      const types = agg((r) => TYPE_NAME[r.question_type] || '其他')
        .map((x) => ({ 题型: x.name, 做: x.n, 正确率: pct(x.ok, x.n) }))
        .sort((a, b) => b.做 - a.做);

      const difficulty = [
        { 档: '易', ...bandRate(rows, 1, 3), 中位用时秒: Math.round(median(secs(rows.filter((r) => Number(r.difficulty) <= 3))) / 1000) },
        { 档: '中', ...bandRate(rows, 4, 6), 中位用时秒: Math.round(median(secs(rows.filter((r) => Number(r.difficulty) >= 4 && Number(r.difficulty) <= 6))) / 1000) },
        { 档: '难', ...bandRate(rows, 7, 9), 中位用时秒: Math.round(median(secs(rows.filter((r) => Number(r.difficulty) >= 7))) / 1000) },
      ];

      // 错题：每题只认最近一次；重复错 = 同一题错了 ≥2 次；二次答对率 = 错过之后又做对的题占比
      const lastByQ = new Map();
      const wrongCount = new Map();
      for (const r of base) {
        const k = String(r.question_id);
        const prev = lastByQ.get(k);
        if (!prev || Number(r.created_at) >= Number(prev.created_at)) lastByQ.set(k, r);
        if (r.is_correct === 0) wrongCount.set(k, (wrongCount.get(k) || 0) + 1);
      }
      const wrongUnique = [...lastByQ.values()].filter((r) => r.is_correct === 0).length;
      const repeatWrong = [...wrongCount.values()].filter((c) => c >= 2).length;
      const everWrong = new Set([...wrongCount.keys()]);
      const fixed = [...everWrong].filter((k) => lastByQ.get(k)?.is_correct === 1).length;

      const last7Start = now - 7 * 86400000;

      return {
        overall: {
          做: rows.length, 对: rightN, 正确率: pct(rightN, graded.length),
          中位用时秒: Math.round(median(secList) / 1000), 平均单题秒: Math.round(avg(secList) / 1000),
          估计分: pct(rightN, graded.length), 活跃天数: daily.filter((n) => n > 0).length,
          连续天数: streak, 最长连续: longest, 窗口天数: Number(days),
        },
        modules,
        chapters: { 最弱: subs.slice(0, 6), 最强: subs.slice(-4).reverse() },
        difficulty,
        types,
        behavior: {
          每日题数: daily,
          秒选占比: rows.length ? Math.round((secList.filter((s) => s <= 6000).length / rows.length) * 100) : 0,
          超时占比: rows.length ? Math.round((secList.filter((s) => s >= 120000).length / rows.length) * 100) : 0,
        },
        errors: { 错题: wrongUnique, 近7天: base.filter((r) => r.is_correct === 0 && Number(r.created_at) >= last7Start).length, 重复错: repeatWrong, 二次答对率: everWrong.size ? Math.round((fixed / everWrong.size) * 100) : null },
      };
    },
    /** 周报（近 7 天 vs 前 7 天）：/api/records/weekly */
    async weekly() {
      const rows = await readEvents(store);
      const DAY = 86400000;
      const now = Date.now();
      const startCur = now - 7 * DAY;
      const startPrev = now - 14 * DAY;
      const bucket = (list) => {
        const n = list.length;
        const ok = list.filter((r) => r.is_correct === 1).length;
        const days = new Set(list.map((r) => new Date(Number(r.created_at) || 0).toDateString())).size;
        const costs = list.map((r) => Number(r.cost_ms) || 0).filter((x) => x > 0).sort((a, b) => a - b);
        return { n, ok, rate: n ? Math.round((ok / n) * 100) : 0, days, medianSec: costs.length ? Math.round(costs[Math.floor(costs.length / 2)] / 1000) : 0 };
      };
      const cur = rows.filter((r) => Number(r.created_at) >= startCur);
      const prev = rows.filter((r) => Number(r.created_at) >= startPrev && Number(r.created_at) < startCur);
      const daily = [];
      for (let i = 6; i >= 0; i--) {
        const d0 = new Date(now - i * DAY); d0.setHours(0, 0, 0, 0);
        const t0 = d0.getTime(); const t1 = t0 + DAY;
        const list = cur.filter((r) => Number(r.created_at) >= t0 && Number(r.created_at) < t1);
        daily.push({ d: (d0.getMonth() + 1) + '-' + d0.getDate(), n: list.length, ok: list.filter((r) => r.is_correct === 1).length });
      }
      const modOf = (r) => r.chapter || r.group_key || '未分类';
      const names = [...new Set([...cur, ...prev].map(modOf))];
      const modules = names.map((name) => {
        const a = bucket(cur.filter((r) => modOf(r) === name));
        const b = bucket(prev.filter((r) => modOf(r) === name));
        return { name, n: a.n, rate: a.rate, prevN: b.n, prevRate: b.rate, delta: a.n && b.n ? a.rate - b.rate : null };
      }).filter((m) => m.n > 0).sort((x, y) => y.n - x.n);
      const chapOf = (r) => r.sub_key || r.chapter || '未分类';
      const chapters = [...new Set(cur.map(chapOf))].map((name) => {
        const list = cur.filter((r) => chapOf(r) === name);
        return { name, n: list.length, rate: list.length ? Math.round((list.filter((r) => r.is_correct === 1).length / list.length) * 100) : 0 };
      }).filter((x) => x.n >= 3);
      const best = chapters.slice().sort((a, b) => b.rate - a.rate || b.n - a.n).slice(0, 2);
      const worst = chapters.slice().filter((x) => x.rate < 60).sort((a, b) => a.rate - b.rate || b.n - a.n).slice(0, 2);
      const bestDay = daily.slice().sort((a, b) => b.n - a.n)[0] || { d: '', n: 0 };
      return { cur: bucket(cur), prev: bucket(prev), daily, modules, best, worst, bestDay };
    },
    /** 统计（与 /api/records/stats 同构，聚合本地记录） */
    async stats() {
      const rows=await readEvents(store);
      const done=latestBy(rows,r=>r.subject+'|'+r.question_id).length;
      return {...summary(rows),done};
    },
    /** 错题本（与 /api/records/wrong 同构：答错题去重 + 分页；只收 is_correct=0 的题；group/sub 按来源归档过滤）
     *  keepFixed=true 时不排除「已订正」的题（练习偏好里关掉自动移出时用） */
    async wrong({ limit = 50, offset = 0, group, sub, chapter, keepFixed } = {}) {
      let rows=visibleWrong(await readEvents(store),keepFixed);
      if (group !== undefined) rows = rows.filter((r) => (r.group_key || '') === group);
      if (sub) rows = rows.filter((r) => (r.sub_key || '') === sub);
      if (chapter) rows = rows.filter((r) => (r.chapter || '') === chapter);
      rows.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
      const seen = new Set();
      const uniq = rows.filter((r) => (seen.has(r.question_id) ? false : (seen.add(r.question_id), true)));
      const total = uniq.length;
      const page = uniq.slice(offset, offset + limit);
      // 自定义题内容从 IndexedDB 取（custom- 前缀）
      const customRows=page.some(r=>String(r.question_id).startsWith('custom-'))?await store.getAll('custom_questions'):[];
      const customOf=new Map(customRows.map(x=>[Number(x.id),x]));
      const ids=page.map(r=>Number(r.question_id)).filter(Number.isFinite);
      const byQuestion=new Map();
      if(ids.length) {
        const bad=tiku.all('PRAGMA table_info(questions)').some(c=>c.name==='q_bad')?'q_bad':'0 AS q_bad';
        for(let i=0;i<ids.length;i+=200) {
          const part=ids.slice(i,i+200);
          const sql='SELECT questionId,paperId,substr(content,1,80) content,length(contentHtml)>0 AS contentHtml,type,answer,answerIndex,'+bad+
            ' FROM questions WHERE questionId IN ('+part.map(()=>'?').join(',')+') ORDER BY id';
          for(const q of tiku.all(sql,...part)) {
            if(!byQuestion.has(+q.questionId))byQuestion.set(+q.questionId,[]);
            byQuestion.get(+q.questionId).push(q);
          }
        }
      }
      const list = [];
      for (const r of page) {
        let q = null;
        if (String(r.question_id).startsWith('custom-')) {
          // 自定义题：题面从 IndexedDB 取
          const cr = customOf.get(Number(String(r.question_id).replace(/^custom-/, '')));
          if (cr) q = { content: cr.prompt + ((cr.images || []).length ? ' [图]' : ''), type: 'custom' };
        } else {
          const options=byQuestion.get(+r.question_id)||[];
          q=+r.paper_id ? options.find(x=>x.paperId===+r.paper_id) : options[0];
          if(q && tiku.resolveRow && [2,3].includes(q.type) && !String(q.answer||'').trim())
            q=tiku.resolveRow(tiku.get('SELECT * FROM questions WHERE questionId=? AND paperId+0=CAST(? AS INTEGER) LIMIT 1',q.questionId,q.paperId));
        }
        const blocked=!!Number(q?.q_bad)||!!tiku.blockedIds?.has(+r.question_id);
        list.push({
          id: r.id,
          paperId:r.paper_id??null,blocked,
          questionId: r.question_id,   // 与 server /api/records/wrong 同构（app.js 点开用此字段）
          content: q?.content ? q.content.slice(0, 60) : (q?.contentHtml ? '（图片题）' : ''),
          available: !!q && !blocked,
          answer: q?.answer != null ? String(q.answer) : '',            // 题库正确答案（不是用户选的）
          answerIndex: Number.isFinite(q?.answerIndex) ? q.answerIndex : -1,
          myAnswer: selectedIndices(r.selected,8).join(','),
          subject: r.subject || '',
          chapter: r.chapter || '',
          time: fmtDT(r.created_at),
          costMs: r.cost_ms ?? null,
          type: q?.type ?? null,
        });
      }
      return { list, total, offset, limit, hasMore: offset + list.length < total };
    },
    // 兼容旧入口。下架题保留原始记录，wrong() 查询时标记不可复练。
    async pruneStale() { return {checked:0,removed:0}; },
    async archiveWrong(body={}) {
      const rows=await readEvents(store);
      const match=rows.find(r=>String(r.id)===String(body.id));
      const changed=rows.filter(r=>r.is_correct===0 && !r.archived &&
        (body.id==null || match && String(r.question_id)===String(match.question_id)) &&
        (body.questionId==null || String(r.question_id)===String(body.questionId)) &&
        (body.group==null || body.group===(r.group_key||'')) && (!body.subject || body.subject===r.subject))
        .map(r=>({...r,archived:1}));
      if(store.putMany)await store.putMany('records',changed);
      else for(const r of changed)await store.put('records',r);
      return {ok:true,archived:changed.length};
    },
    /** 最近记录（与 /api/records/recent 同构） */
    async recent({ limit = 20 } = {}) {
      const rows = (await readEvents(store)).slice().sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).slice(0, limit);
      const list = [];
      for (const r of rows) {
        const q = tiku.get('SELECT content, contentHtml, type, answer, answerIndex FROM questions WHERE questionId = ? LIMIT 1', r.question_id);
        list.push({
          questionId: r.question_id,
          subject: r.subject || '',
          chapter: r.chapter || '',
          content: q?.content ? q.content.slice(0, 60) : (q?.contentHtml ? '（图片题）' : null),
          type: q?.type ?? null,
          correct: !!r.is_correct,
          time: fmtDT(r.created_at),
          costMs: r.cost_ms,
        });
      }
      return list;
    },
    /** 来源分组总览（与 /api/records/wrong/groups、/api/favorites/groups、/api/notes/groups 同构）：
     *  target='wrong'|'favorites'|'notes' → [{key,name,count,subs:[...]}] */
    async groups(target,keepFixed) {
      let rows;
      if (target === 'wrong') {
        rows=visibleWrong(await readEvents(store),keepFixed);
      } else {
        rows = await store.getAll(target);
      }
      return buildLocalGroups(rows);
    },
    /** 考点名映射（question_keypoints 表）：{ [questionId]: kpName }。报告要按考点下钻，题面本身不带考点 */
    keypoints({ ids }) {
      return keypointMapOf(tiku, ids);
    },
    /** 每个考点 / 每个二级题型「做过多少道不同的题」（题库树三级行的 已完成/总数 用） */
    async kpDone({ subject } = {}) {
      const recs = await readEvents(store);
      const ids = [...new Set(recs.filter((r) => !subject || r.subject === subject).map((r) => Number(r.question_id)).filter(Number.isFinite))];
      const kp = {};
      const sub = {};
      for (let i = 0; i < ids.length; i += 400) {
        const chunk = ids.slice(i, i + 400);
        const ph = chunk.map(() => '?').join(',');
        try {
          for (const r of tiku.all(`SELECT k.kpName AS kp, COUNT(DISTINCT k.questionId) AS n FROM question_keypoints k WHERE k.questionId IN (${ph}) GROUP BY k.kpName`, ...chunk)) {
            if (r.kp) kp[r.kp] = (kp[r.kp] || 0) + (Number(r.n) || 0);
          }
        } catch { /* 没有考点表的库就跳过 */ }
        try {
          for (const r of tiku.all(`SELECT COALESCE(NULLIF(TRIM(c.sub), ''), '') AS sb, COUNT(DISTINCT c.question_id) AS n FROM question_categories c WHERE c.question_id IN (${ph}) GROUP BY sb`, ...chunk)) {
            const k = r.sb || '';
            sub[k] = (sub[k] || 0) + (Number(r.n) || 0);
          }
        } catch { /* 同上 */ }
      }
      return { kp, sub };
    },
    /** 参照统计（本地口径，明确不是「全站」）：按请求的题目 id 给出
     *  - q:   { [id]: { n, wrong, top, topN } }  该题你做过几次、错几次、最常选的错误选项
     *  - kp:  { [kpName]: { n, ok } }            这些题所在考点上你的历史正确率
     */
    async refstats({ ids, paperId }) {
      const list = (ids || []).map(Number).filter((x) => Number.isFinite(x));
      const q = {};
      const kp = {};
      if (!list.length) return { q, kp };
      const kpMap = keypointMapOf(tiku, list);
      const wantKp = new Set(Object.values(kpMap));
      const recs = await readEvents(store);
      const byQ = new Map();
      for (const r of recs) {
        const id = Number(r.question_id);
        if (!byQ.has(id)) byQ.set(id, []);
        byQ.get(id).push(r);
      }
      for (const id of list) {
        const rows = byQ.get(id) || [];
        const rs = Number(paperId) ? rows.filter(r=>Number(r.paper_id)===Number(paperId)) : rows;
        if (!rs.length) continue;
        const wrongs = rs.filter((r) => r.is_correct === 0);
        const tally = new Map();
        // 同题异卷可能调换选项。仅在试卷、答案与历史选择均可核实时统计错选。
        const papers = new Set(rs.map(r=>Number(r.paper_id)));
        const paper = Number(paperId) || (papers.size===1 ? Number(rs[0].paper_id) : 0);
        const row = wrongs.length && paper ? readQuestionRow(tiku,id,paper) : null;
        if (row) {
          const {correct} = checkAnswer(row,[]);
          const count = optionsOf(row).length;
          if (correct.length) for (const r of wrongs) {
            for (const sel of selectedIndices(r.selected,count)) {
              if (!correct.includes(sel)) tally.set(sel,(tally.get(sel)||0)+1);
            }
          }
        }
        let top = null; let topN = 0;
        for (const [k, v] of tally) if (v > topN) { top = k; topN = v; }
        q[id] = { n: rs.length, wrong: wrongs.length, top, topN };
      }
      if (wantKp.size) {
        // 只统计这些考点下的题，避免把整个题库扫一遍
        for (const name of wantKp) {
          const rows = tiku.all(
            `SELECT questionId FROM question_keypoints WHERE kpName = ? LIMIT 20000`, name
          );
          const idSet = new Set(rows.map((r) => Number(r.questionId)));
          let n = 0; let ok = 0;
          for (const r of recs) {
            if (!idSet.has(Number(r.question_id))) continue;
            if (r.is_correct == null) continue;
            n++; if (r.is_correct) ok++;
          }
          if (n) kp[name] = { n, ok };
        }
      }
      return { q, kp };
    },
    /** 一键整理（与 /api/organize 同构，幂等可重复）：按题目真实来源重算归档列，历史未分类题自动归类 */
    async organize(target) {
      const kind = target === 'wrong' ? 'records' : target;
      if (!['records', 'favorites', 'notes'].includes(kind)) throw new Error('target 应为 wrong / favorites / notes');
      const rows = await store.getAll(kind);
      const groupCount = new Map();
      const updates = [];
      let total = 0;
      for (const r of rows) {
        if (target === 'wrong' && r.is_correct !== 0) continue; // 只整理错题记录
        total++;
        const cls = classifyLocal(store, tiku, r.question_id);
        const gk = cls.groupKey ?? '';
        const sk = cls.subKey ?? '';
        groupCount.set(gk, (groupCount.get(gk) || 0) + 1);
        if (gk !== (r.group_key || '') || sk !== (r.sub_key || '')) {
          updates.push({ ...r, group_key: gk, sub_key: sk });
        }
      }
      for (const u of updates) await store.put(kind, u);
      const groups = [...groupCount.entries()]
        .map(([key, count]) => ({ key, name: sourceGroupName(key), count }))
        .sort((a, b) => SOURCE_GROUPS.findIndex((g) => g.key === a.key) - SOURCE_GROUPS.findIndex((g) => g.key === b.key));
      return { ok: true, target, total, fixed: updates.length, groups };
    },
    /**
     * 申论/综应批改记录（离线存 IndexedDB 的 essays store）。
     * - saveEssay：每次批改落一条，含分数、作答原文、批改全文
     * - essays：倒序列表（回看用）
     * - essayStats：分数趋势 + 平均/首末/最高，全是「拿到满分百分比」口径
     */
    async saveEssay({ questionId, paperId = null, subject = '', chapter = '', answer = '', content = '', score = '', fullScore = null } = {}) {
      if (!String(content || '').trim()) throw new Error('缺少批改内容');
      const ai = parseScore(score, fullScore);
      await store.put('essays', {
        question_id: String(questionId || ''), paper_id: paperId,
        subject, chapter,
        answer: String(answer || ''),
        content: String(content || ''),
        score: String(score || ''),
        full_score: fullScore == null ? null : Number(fullScore),
        got: ai.got, full: ai.full,
        created_at: Date.now(),
      });
      return { ok: true };
    },
    async essays({ limit = 50, offset = 0 } = {}) {
      const rows = await store.getAll('essays');
      rows.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
      const total = rows.length;
      const page = rows.slice(offset, offset + limit);
      return {
        total, offset, limit, hasMore: offset + page.length < total,
        list: page.map((r) => ({
          id: r.id,
          questionId: r.question_id,
          paperId: r.paper_id ?? null,
          subject: r.subject || '',
          chapter: r.chapter || '',
          score: r.score || '',
          fullScore: r.full_score ?? null,
          answer: String(r.answer || ''),
          content: String(r.content || ''),
          pct: r.full ? Math.round((Number(r.got) / Number(r.full)) * 100) : null,
          time: fmtDT(r.created_at),
          ts: r.created_at || 0,
        })),
      };
    },
    async essayStats() {
      const rows = (await store.getAll('essays')).sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
      const pts = rows
        .map((r) => ({ ts: r.created_at || 0, got: Number(r.got), full: Number(r.full), name: r.chapter || r.subject || '' }))
        .filter((x) => Number.isFinite(x.got) && Number.isFinite(x.full) && x.full > 0);
      const pcts = pts.map((x) => Math.round((x.got / x.full) * 100));
      return {
        count: rows.length,
        graded: pts.length,
        avgPct: pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null,
        firstPct: pcts.length ? pcts[0] : null,
        lastPct: pcts.length ? pcts[pcts.length - 1] : null,
        bestPct: pcts.length ? Math.max(...pcts) : null,
        trend: pts.map((x, i) => ({ ts: x.ts, pct: pcts[i], name: x.name })),
      };
    },
  };
}

/** 从「11/15」「11 分」「三档」这类评分文本里抠出分数（拿不到就返回 null） */
function parseScore(score, fullScore) {
  const s = String(score || '');
  const m = /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/.exec(s);
  if (m) return { got: Number(m[1]), full: Number(m[2]) };
  const n = /(\d+(?:\.\d+)?)/.exec(s);
  if (n && fullScore) return { got: Number(n[1]), full: Number(fullScore) };
  return { got: null, full: fullScore ? Number(fullScore) : null };
}

// ---------- 图片层 ----------
/** 公式图查询 + 真图形缓存（images 引擎适配器） */
export function createImagesApi(images) {
  return {
    /** 公式图：按 latex key 取 blob（未命中返回 null） */
    formula(key) {
      if (!key) return null;
      // Android 的 CursorWindow 装不下完整的大图。第一段兼顾常见小图，后续分片按字节拼回。
      const chunk=512*1024;
      const sql='SELECT mime, length(blob) AS size, substr(blob, ?, ?) AS blob FROM images WHERE key = ?';
      const r=images.get(sql,1,chunk,key);
      if(!r)return null;
      if(!Number.isSafeInteger(r.size)||r.size<1||r.size>32*1024*1024)throw Error('题图大小无效');
      if(r.blob?.length===r.size)return {mime:r.mime,blob:r.blob};
      const blob=new Uint8Array(r.size);
      for(let at=0;at<r.size;at+=chunk) {
        const part=at===0?r:images.get(sql,at+1,chunk,key);
        if(part?.size!==r.size || part.mime!==r.mime || part.blob?.length!==Math.min(chunk,r.size-at))throw Error('题图读取不完整');
        blob.set(part.blob,at);
      }
      return {mime:r.mime,blob};
    },
    /** 题目内图片 URL 改写：contentHtml 中的 formulas URL → /formula/<key>（同源相对路径，SW 可拦截；Capacitor/浏览器通用） */
    rewriteHtml(html) {
      if (!html || !html.includes('<img')) return html;
      return html.replace(/src="https?:\/\/[^"]*formulas\?latex=([^&"]+)(?:&[^"]*)?"/g, (m, key) => `src="/formula/${encodeURIComponent(decodeURIComponent(key))}"`);
    },
  };
}

// ---------- 总入口 ----------
/**
 * @param {object} opts
 *   opts.tiku     — 题库引擎适配器 {get, all}
 *   opts.practice — q_material_map/q_materials 引擎适配器（可同 tiku）
 *   opts.images   — 图片库引擎适配器（可省略）
 *   opts.store    — 记录存储适配器（阶段 3 提供 IndexedDB 实现）
 * @returns {{ query, records, images, stats }}
 */
export async function initLocalApi(opts) {
  const { tiku, practice = tiku, images = null, store } = opts;
  if (!tiku || !store) throw new Error('initLocalApi 需要 tiku 与 store 适配器');
  const records = await readEvents(store);
  const stats = aggregateStats(records, tiku);
  // 统计是可重建的派生数据。提交成功后只合入新事件，避免把刷新失败误报为作答失败。
  async function refreshStats(added) {
    try { aggregateStats(added,tiku,stats); }
    catch(error){ console.warn('进度刷新失败，重启时将从已保存的作答重新生成',error.message); }
  }
  const query = createLocalApi(tiku, practice, stats);
  const recordsApi = createRecordsApi(store, tiku, refreshStats);
  const imagesApi = images ? createImagesApi(images) : null;
  return { query, records: recordsApi, images: imagesApi, stats, store };
}

/**
 * 浏览器端入口（阶段 3）：自动使用 IndexedDB 记录存储。
 * 题库引擎需调用方注入（阶段 4 双模式切换时由 app.js 传入 sql.js/CapacitorSQLite 引擎）。
 * @param {object} [opts] 同 initLocalApi，store 可省略（默认 createIdbStore()）
 */
export async function initLocalApiBrowser(opts = {}) {
  const store = opts.store || createIdbStore(opts.storeOpts || {});
  if (store.journalRead) {
    const { recoverInterruptedImport } = await import('./backup.js');
    await recoverInterruptedImport(store);
  }
  return initLocalApi({ ...opts, store });
}
