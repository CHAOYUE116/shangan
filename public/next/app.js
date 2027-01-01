/* 上岸 · 新版前端（真实数据，server/local 双模式） */
'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
let images,questionHtml,materials,materialText,preferences;
function safeHtml(html) {
  return questionHtml && images ? questionHtml(html,images) : esc(html);
}

// 题面在插入 DOM 之前已经本地化。动态插入的单张图片和子树也要处理。
function hydrateImages(root) {
  if(!images || !root?.querySelectorAll)return;
  if(root.matches?.('img'))images.resolve(root);
  for(const img of root.querySelectorAll('img')) images.resolve(img);
}
document.addEventListener('error',event=>{
  if(event.target?.matches?.('img[data-question-image]')) images?.unavailable(event.target);
},true);

if (typeof MutationObserver !== 'undefined') {
  const mo = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes') hydrateImages(m.target);
      else for (const n of m.addedNodes) if (n.nodeType === 1) hydrateImages(n);
    }
  });
  const startImgWatch = () => {
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    hydrateImages(document.body);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startImgWatch, { once: true });
  else startImgWatch();
}

/* 选项/解析渲染：含公式图（<img>）时走 safeHtml 保留图片，否则按纯文本转义 */
const hasRichHtml = (s) => /<img\b/i.test(String(s || ''));
function renderRichText(s) {
  const t = String(s || '');
  if (hasRichHtml(t)) return safeHtml(t);
  return esc(t.replace(/<[^>]+>/g, ''));
}
function renderOption(o) {
  return renderRichText(o);
}
/** 选项里带公式/图时优先用 optionsHtml（与 options 同序，缺省回落纯文本） */
function optRich(q, plain, i) {
  const rich = q && Array.isArray(q.optionsHtml) ? q.optionsHtml[i] : null;
  return rich || plain;
}

async function api(path, opts) {
  if (/^\/api\/records\/(?:wrong(?:\/groups)?|stats)(?:\?|$)/.test(path) &&
      (!opts?.method || opts.method==='GET') && !/[?&]keepFixed=/.test(path)) {
    path+=(path.includes('?')?'&':'?')+'keepFixed='+(S.settings?.dropFixed===false?'1':'0');
  }
  if (window.__LOCAL_API_PROMISE__) return (await window.__LOCAL_API_PROMISE__)(path, opts);
  const r = await fetch(path, opts);
  if (!r.ok) {
    let msg = `请求失败 (${r.status})`;
    try { msg = (await r.json()).error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return r.json();
}

function toast(msg, ms) {
  const t = $('#toast');
  t._practiceHint = false;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), ms || 1800);
}
// 切换题目或打开弹层后，上一屏的操作提示会遮住题号或保存按钮。仅收起提示，保留报错。
function practiceHint(msg, ms) {
  toast(msg, ms);
  $('#toast')._practiceHint = true;
}
function dismissPracticeHint() {
  const t = $('#toast');
  if (!t?._practiceHint) return;
  clearTimeout(t._t);
  t._practiceHint = false;
  t.classList.remove('show');
  t.textContent = '';
}
// 弹窗、离开页面以及切题都会取消这一轮自动翻题，包含判分尚未返回的情况。
let autoNextEpoch = 0;
// 移动端 click 在手指松开时才派发。先按下笔记/答题卡再松手时也要保留原题。
document.addEventListener('pointerdown',event=>{
  if (S.practice.open && event.target.closest('#practice button, #practice textarea, #practice input, #practice img')) pauseAutoNext();
},true);
function pauseAutoNext() {
  clearTimeout(S.autoNextTimer);
  S.autoNextTimer = null;
  autoNextEpoch++;
}
function sheet(html) {
  dismissPracticeHint();
  if (S.practice.open) pauseAutoNext();
  const w = $('#sheet');
  w.innerHTML = `<div class="sheet">${html}</div>`;
  materials?.mount(w);
  w.hidden = false;
  w.onclick = (e) => { if (e.target === w) closeSheet(); };
  const b = w.querySelector('.sheet-close');
  if (b) b.onclick = closeSheet;
}
function closeSheet() { const w = $('#sheet'); w.hidden = true; w.innerHTML = ''; }

const APP_VERSION = '1.0.5';

let feedback;
const BROWSE_KEY = 'sg_browse_v1';
const DEFAULT_PROFILE = { examType: '公务员', province: '山东', examName: '公务员备考', examDate: '', dailyGoal: 20, scheme: '公务员·国考', excluded: [] };

/* ---------- 考试组合（2026-11） ----------
 * 以前的毛病：科目是全局的，公基 2.3 万题占事业编 57%，随机 15 题里 8~9 道是公基；
 * 但浙江统考、联考 A 类根本不考公基，只有福建《综合基础知识》、山西《综合知识》考。
 * 现在一场考试 = 若干科目 + 权重，每日任务、随机练习、组卷都按权重分配额，不按题库比例。
 */
const EXAM_SCHEMES = {
  '公务员·国考': { type: '公务员', subs: [['公务员·行测', 6], ['公务员·申论', 4]] },
  '公务员·省考': { type: '公务员', subs: [['公务员·行测', 6], ['公务员·申论', 4]] },
  '事业编·联考A类': { type: '事业编', subs: [['事业编·职测', 6], ['事业编·综应', 4]] },
  '事业编·浙江统考': { type: '事业编', subs: [['事业编·职测', 6], ['事业编·综应', 4]] },
  '事业编·福建综合基础': { type: '事业编', subs: [['事业编·公基', 7], ['事业编·综应', 3]] },
  '事业编·山西综合知识': { type: '事业编', subs: [['事业编·公基', 10]] },
  '三支一扶·综合知识': { type: '三支一扶', subs: [['事业编·公基', 6], ['事业编·职测', 4]] },
};
// 不能让另一个考试类型的组合进入每日抽题和模拟考试。
function schemeNameFor(p) {
  const type = p.examType || DEFAULT_PROFILE.examType;
  if (EXAM_SCHEMES[p.scheme]?.type === type) return p.scheme;
  if (type === '公务员' && /省考/.test(p.examName || '')) return '公务员·省考';
  return Object.keys(EXAM_SCHEMES).find(name => EXAM_SCHEMES[name].type === type) || DEFAULT_PROFILE.scheme;
}
function currentScheme() {
  const name = schemeNameFor(S.profile);
  return { name, ...EXAM_SCHEMES[name] };
}
/** 本场考试要练的科目（已剔除"我不考这科"的），按权重降序 */
function planSubjects(profile) {
  const plan=EXAM_SCHEMES[schemeNameFor(profile)];
  const active=plan.subs.filter(([name])=>!profile.excluded?.includes(name));
  return active.length ? active : plan.subs;
}
function toggleSubject(profile, subject) {
  const off = new Set(profile.excluded || []);
  if (off.has(subject)) off.delete(subject); else off.add(subject);
  const scheme=EXAM_SCHEMES[schemeNameFor(profile)];
  if (scheme.subs.every(([name])=>off.has(name))) { toast('至少要留一科');return profile; }
  return {...profile,excluded:[...off]};
}
function planOptions(p,ob=false) {
  const scheme=schemeNameFor(p);
  const choices=Object.entries(EXAM_SCHEMES).filter(([,v])=>v.type===p.examType);
  const active=planSubjects(p).map(([name])=>name);
  const objective=active.filter(name=>!/申论|综应/.test(name));
  const short=name=>name.split('·').pop();
  const label=objective.length?objective.map(short).join('、')+' · 每日 '+p.dailyGoal+' 题':short(active[0])+' · 练一份材料';
  const hint=objective.length&&objective.length<active.length?'主观题可在题库按材料练习。':'';
  const names={职测:'职业能力倾向测验',综应:'综合应用能力',公基:'公共基础知识',行测:'行政职业能力测验',申论:'阅读材料与写作'};
  return `<div class="plan-options">
    <div class="filter-label">考试组合</div>
    <div class="chips" role="group" aria-label="考试组合">${choices.map(([name])=>
      `<button class="chip ${name===scheme?'active':''}" data-${ob?'ob':'profile'}-scheme="${esc(name)}" aria-pressed="${name===scheme}">${esc(short(name))}</button>`).join('')}</div>
    <div class="filter-label">要练的科目 <small>至少保留一科</small></div>
    <div class="plan-subjects" role="group" aria-label="要练的科目">${EXAM_SCHEMES[scheme].subs.map(([name])=>{
      const on=active.includes(name),sub=short(name);
      return `<button type="button" class="plan-pick" data-${ob?'ob-subject':'profile-exclude'}="${esc(name)}" aria-pressed="${on}">
        <strong>${esc(sub)}</strong><span>${esc(names[sub])}</span><i aria-hidden="true">${on?'✓':''}</i></button>`;
    }).join('')}</div>
    <div class="plan-preview" aria-live="polite"><span>今日任务预览</span><b>${esc(label)}</b>${hint?`<small>${hint}</small>`:''}</div>
  </div>`;
}
function schemeSubjects() {
  return planSubjects(S.profile).map(([subject,w])=>({subject,w}));
}
/** 按权重把 n 道题分给各科目：先保底 1 道，剩下的按权重摊，余数给权重最大的 */
function quotaFor(n, objectiveOnly = false) {
  // 每日任务只做客观题：综应/申论是主观题（作文、材料分析），塞进每日 15 题里体验很差，
  // 这两科走「按试卷/按考点」的整卷练习。主观题科目在题库里仍然可见可练。
  let subs = schemeSubjects();
  if (objectiveOnly) {
    const obj = subs.filter((x) => !/综应|申论/.test(x.subject));
    if (obj.length) subs = obj;
  }
  const total = subs.reduce((a, b) => a + b.w, 0) || 1;
  const raw = subs.map((s) => ({ subject: s.subject, v: (n * s.w) / total }));
  const out = raw.map((r) => ({ subject: r.subject, n: Math.max(n >= subs.length ? 1 : 0, Math.floor(r.v)) }));
  let left = n - out.reduce((a, b) => a + b.n, 0);
  // 余数按小数部分从大到小补
  const order = raw.map((r, i) => ({ i, frac: r.v - Math.floor(r.v) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; left > 0; k = (k + 1) % order.length) { out[order[k].i].n += 1; left--; }
  while (left < 0) { const i = out.findIndex((o) => o.n > 0); if (i < 0) break; out[i].n -= 1; left++; }
  return out.filter((o) => o.n > 0);
}
// 旧档案只在内存里纠正不匹配的组合，原来的日期和自定义名称保留。
function fixProfile(p) {
  if (!p) return p;
  const scheme = schemeNameFor(p);
  const {type, subs} = EXAM_SCHEMES[scheme];
  const excluded = Array.isArray(p.excluded)
    ? subs.map(([subject]) => subject).filter(subject => p.excluded.includes(subject)) : [];
  const oldDefault = type !== '公务员' && /^(?:2027 )?国考$/.test(p.examName);
  const examName = !p.examName || oldDefault ? type + '备考' : p.examName;
  return { ...p, examType:type, examName, scheme, excluded:excluded.length===subs.length ? [] : excluded };
}
function changeExamType(profile, type) {
  if (profile.examType === type) return profile;
  const generated = !profile.examName || profile.examName === profile.examType+'备考' ||
    Object.values(OB_DATES).some(rows => rows.some(row => row.name === profile.examName)) ||
    /^(国考|省考|三支一扶|事业单位联考)$/.test(profile.examName);
  const next = {...profile, examType:type, scheme:'', excluded:[]};
  if (generated) next.examName = type+'备考';
  return fixProfile(next);
}
let profiles;
function loadProfile() {
  try {
    const raw = localStorage.getItem('sg_profile');
    const clean = profiles.profileText(raw);
    if (!clean) return null;
    // 只清理旧档案中的引导临时值，不改动正式 AI 配置或重排考试目标。
    if (clean !== raw) {
      try { localStorage.setItem('sg_profile', clean); } catch { /* 本次仍使用过滤后的档案 */ }
    }
    return fixProfile(JSON.parse(clean));
  } catch { return null; }
}
function saveProfile(value) {
  const p = fixProfile(profiles.studyProfile(value));
  if (!p) throw Error('备考档案格式无效');
  localStorage.setItem('sg_profile', JSON.stringify(p));
  S.profile = p;
  S.browsing=false;
  try { localStorage.removeItem(BROWSE_KEY); } catch { /* 已确认的档案始终优先 */ }
}

const S = {
  profile: DEFAULT_PROFILE,
  tab: 'home',
  subjects: [],
  stats: null,
  lib: { view: 'subjects', subject: null, chapters: [], categories: [], papers: [], filter: { category: '全部', year: '全部', type: '全部' }, show: 80 },
  search: { q: '', list: [] },
  review: { tab: 'wrong', data: { wrong: [], fav: [], notes: [] }, loaded: {}, chapter: '' },
  practice: { open: false, qs: [], idx: 0, selected: null, confirmed: false, answers: {}, results: [], feedback: null, elapsed: 0, timer: null, ai: '', aiLoading: false, aiChat: [], aiError: '', aiCached: false, subject: '', title: '', kind: '', lastWrongIds: [], exam: false, remaining: 0, limitSec: 0 },
  planView: false,
  plan: null,
  examResult: null,
  meView: 'main',
  agents: [],
  skills: [],
  smart: { scope: 'weak', count: 20, difficulty: 'balanced', types: [1], year: 'all' },
};

const SUBJECT_RANK = { '公务员·行测': 0, '公务员·申论': 1, '事业编·综应': 2, '事业编·职测': 3, '事业编·公基': 4 };
function visibleSubjects() {
  if (S.browsing) return S.subjects.slice();
  const t = S.profile.examType;
  const byType = (t === '事业编' || t === '三支一扶')
    ? S.subjects.filter((s) => s.subjectName.startsWith('事业编'))
    : S.subjects.filter((s) => s.subjectName.startsWith('公务员'));
  // 先按「本场考试考什么」排：考试组合里的科目在前（权重高的更前），
  // 组合外的科目仍然保留（用户可能想看题库），但排到后面并标灰。
  const subs = schemeSubjects();
  const rankOf = (name) => {
    const i = subs.findIndex((x) => x.subject === name);
    return i < 0 ? 100 + (SUBJECT_RANK[name] ?? 9) : i;
  };
  return byType.slice().sort((a, b) => rankOf(a.subjectName) - rankOf(b.subjectName));
}
/** 本场考试不考的科目（用来在题库页标「不考」） */
function notInScheme(name) { return !S.browsing && !schemeSubjects().some((x) => x.subject === name); }
function defaultSubject() {
  const subs = visibleSubjects();
  if (!subs.length) return '';
  // 优先用考试组合的第一科：浙江统考就是职测，福建综合基础就是公基
  const first = S.browsing ? null : schemeSubjects()[0];
  if (first) {
    const hit = subs.find((s) => s.subjectName === first.subject);
    if (hit) return hit.subjectName;
  }
  const last = localStorage.getItem('sg_last_subject');
  if (last && subs.some((s) => s.subjectName === last)) return last;
  // 申论/综应是主观题，和客观题刷题体验完全不同，没练过时先不选它们
  const objective = subs.filter((s) => !/申论|综应/.test(s.subjectName));
  const pool = objective.length ? objective : subs;
  return pool.slice().sort((x, y) => (Number(y.questions) || 0) - (Number(x.questions) || 0))[0].subjectName;
}
function daysLeft() {
  return Math.max(0, profiles.examDays(S.profile.examDate) ?? 0);
}
function examDateStatus() {
  const left = profiles.examDays(S.profile.examDate);
  if (left == null || left < 0) return '设置考试日期';
  return left === 0 ? '今天考试' : `距考试 ${left} 天`;
}

function examDateLink() {
  if (S.browsing) return '<span class="eyebrow">首页</span>';
  const left=daysLeft();
  if (left>0) return `<span class="eyebrow">距离考试还有 <b>${left}</b> 天</span>`;
  const label=examDateStatus();
  if (label==='今天考试') return '<span class="eyebrow">今天考试，祝你顺利</span>';
  return `<button class="exam-date" data-act="profile">${label} ›</button>`;
}
function fmtTime(sec) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}
function todayCount() {
  const d = new Date();
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const arr = (S.stats && S.stats.daily) || [];
  const hit = arr.find((x) => x.d === key);
  return hit ? Number(hit.c) || 0 : 0;
}
function dailyGoal() { return S.profile.dailyGoal || 20; }
function dailyRemaining() { return Math.max(0, dailyGoal() - todayCount()); }
/* 一次请求最多只回 15 道（服务端限制），要 20 道或 50 道就得循环补齐。
   以前「50 题模考」实际只给 15 题、「20 题每日任务」只给 15 题，就是这个原因。 */
async function fetchPool(subject, need, types = '1,2,3,5') {
  const out = []; const seen = new Set();
  for (let round = 0; round < 8 && out.length < need; round++) {
    const ask = Math.min(60, Math.max(need - out.length, 15) * 2);
    let rows = [];
    try { rows = await api(`/api/practice?subject=${encodeURIComponent(subject)}&n=${ask}&mock=0&year=10&difficulty=random&types=${types}`); } catch { break; }
    let added = 0;
    for (const q of rows || []) {
      const k = String(q.questionId ?? q.id);
      if (seen.has(k) || !grading.isGradable(q)) continue;
      seen.add(k); out.push(q); added++;
      if (out.length >= need) break;
    }
    if (!added) break;
  }
  return out;
}

function dailySubject() {
  // 取本场考试权重最高的科目（原来写死「事业编→职测」，公基/综应永远轮不到）
  return schemeSubjects()[0].subject;
}

// 按考点抽题（走了 /api/practice 的 keypoint 分支），带难度档
async function fetchByKp(subject, kp, n, difficulty = 'random') {
  const url = `/api/practice?subject=${encodeURIComponent(subject)}&keypoint=${encodeURIComponent(kp)}&n=${Math.max(2, n)}&mock=0&year=10&difficulty=${difficulty}&types=1,2,3,5`;
  try { return (await api(url)) || []; } catch { return []; }
}

/** 按「章节（模块）」抽题：实验版能力账本按章节记账，抽题也要能按章节抽 */
async function fetchByChapter(subject, chapter, n, difficulty = 'random') {
  const url = `/api/practice?subject=${encodeURIComponent(subject)}&chapters=${encodeURIComponent(chapter)}&n=${Math.max(2, n)}&mock=0&year=10&difficulty=${difficulty}&types=1,2,3,5`;
  try { return (await api(url)) || []; } catch { return []; }
}

/* ---------- 复习排期（本机） ---------- */
const REVIEW_KEY = 'sg_review_v1';
// 记忆层档位（天）。正式版保持原表；实验版（0.7）换成更密的档位。
// 依据 tools/lab-policy.mjs 的调度对照实验（60 个知识点 × 90 天，固定表 vs 遗忘曲线）：
//   1/2/4/7/15/30 → 947 次复习，复习时平均保持率 64.0%
//   1/1/2/4/9/18  → 949 次复习，平均保持率 70.8%
// 换 FSRS（按遗忘曲线排期）达到同等 70% 保持率只需 896 次（省 7.5%），
// 所以「换算法」收益很小，真正的问题是原档位表把保持率压在 64%——加密一档就够了。
const INTERVALS = [0, 1, 2, 4, 7, 15, 30];            // 正式版档位
const INTERVALS_LAB = [0, 1, 1, 2, 4, 9, 18];          // 实验版（0.7）加密档位
function intervalsOf() { return window.__ENGINE_ON__ ? INTERVALS_LAB : INTERVALS; }
function loadReviewState() { try { return JSON.parse(localStorage.getItem(REVIEW_KEY) || '{}'); } catch { return {}; } }
function saveReviewState(v) {
  try {
    localStorage.setItem(REVIEW_KEY, JSON.stringify(v));
  } catch (e) {
    // localStorage 只有 5MB，复习条目每条约 90 字节；真做满 5 万题会顶到上限，
    // 顶不住时先丢「已掌握」的条目（它们本来就不再参与复习），让写入活下来。
    try {
      const slim = {};
      for (const [k, r] of Object.entries(v)) if (!r || !r.mastered) slim[k] = r;
      localStorage.setItem(REVIEW_KEY, JSON.stringify(slim));
    } catch (_) { /* 仍然写不进：本轮复习状态放弃，不影响答题 */ }
  }
}
function updateReview(qid, ok, costMs, difficulty, paperId) {
  const m = loadReviewState(); const k = String(qid);
  const r = m[k] || { level: 1, next: 0, wrong: 0, streak: 0, mastered: false };
  const cost = Number(costMs) || 0;
  // 难度加权：题库里的 difficulty 是 1-5 的真题难度。难题忘得快，间隔压到 0.8；
  // 简单题可以拉长到 1.15。没有难度值的题按 1.0 处理，不影响老数据。
  const diff = Number(difficulty) || 0;
  const factor = diff >= 4 ? 0.8 : diff > 0 && diff <= 2 ? 1.15 : 1;
  // 「会但慢」：答对了但比这道题平时的用时翻一倍还多（且超过 45 秒），
  // 说明是硬算/半蒙出来的，不该按正常答对升级。8 秒答对和 80 秒蒙对
  // 在纯 Leitner 里是同一次成功，这是它最失真的一处。
  const base = Number(r.avgCost) || 0;
  const slow = ok && cost > 0 && cost > Math.max(45000, base * 2);
  if (ok) {
    r.streak = (r.streak || 0) + 1;
    if (!slow) r.level = Math.min(6, (r.level || 1) + 1);
    // 「掌握」的门槛：连对 3 次、且间隔已经推到 7 天档。
    // 慢答对不升档，所以蒙对的题到不了这一档。
    if (r.streak >= 3 && r.level >= 4) r.mastered = true;
    // 间隔按天算，但保留小数：难度 5 的第 2 档是 2×0.8=1.6 天，难度 2 的是 2×1.15=2.3 天，
    // 取整会把这两者抹平成同一个 2 天，加权就白做了。
    const iv = intervalsOf();
    r.next = Date.now() + Math.max(1, iv[Math.min(6, r.level)] * factor) * 86400000;
  } else {
    r.streak = 0; r.level = 1; r.wrong = (r.wrong || 0) + 1; r.mastered = false;
    r.next = Date.now() + 86400000;
  }
  // 每题自己的用时基线（指数平滑），下次判「慢」用
  if (cost > 0) r.avgCost = base ? Math.round(base * 0.7 + cost * 0.3) : cost;
  // 判「掌握」不等于这辈子不用再看：30 天后回炉抽检一次，
  // 答错就掉回 level 1（上面的 else 分支），答对再推 30 天。
  if (r.mastered) { r.recheckAt = Date.now() + 30 * 86400000; r.next = r.recheckAt; }
  r.last = Date.now();
  r.lastSlow = !!slow;
  if (Number(paperId)>0) r.paperId=Number(paperId);
  m[k] = r; saveReviewState(m);
  return { slow, level: r.level, mastered: !!r.mastered };
}
// 一次性迁移：老数据里 next=0 的错题会全部「今天到期」，
// 直接摊到未来若干天，每天 PER_DAY 道，避免首页出现 189 道债。
const SPREAD_FLAG = 'sg_review_spread_v1';
function spreadLegacyReviews(perDay = 15) {
  if (localStorage.getItem(SPREAD_FLAG)) return;
  const m = loadReviewState();
  const now = Date.now();
  const overdue = Object.entries(m)
    .filter(([, r]) => !r.mastered && (r.next || 0) <= now)
    .map(([k, r]) => ({ k, r, t: r.next || 0, w: r.wrong || 0 }))
    .sort((a, b) => b.w - a.w || a.t - b.t);
  if (overdue.length <= perDay) { localStorage.setItem(SPREAD_FLAG, '1'); return; }
  overdue.forEach((it, i) => {
    const day = Math.floor(i / perDay);
    const target = new Date(); target.setHours(9, 0, 0, 0); target.setDate(target.getDate() + day);
    m[it.k].next = target.getTime();
  });
  saveReviewState(m);
  localStorage.setItem(SPREAD_FLAG, '1');
  console.log(`[review] 摊平 ${overdue.length} 道错题，每天 ${perDay} 道`);
}

function reviewCountOn(dayOffset) {
  const m = loadReviewState();
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() + dayOffset);
  const end = new Date(start); end.setHours(23, 59, 59, 999);
  return Object.values(m).filter((r) => (!r.mastered || !!r.recheckAt) && (r.next || 0) >= start.getTime() && (r.next || 0) <= end.getTime()).length;
}
function dueIds() {
  const m = loadReviewState();
  const end = new Date(); end.setHours(23, 59, 59, 999);
  // 到期队列按「错得多、拖得久」优先：错 3 次的题应该排在错 1 次的前面，
  // 否则每天 15 道的额度会被一批只错一次的题占满，真正的硬骨头永远排不上。
  return Object.entries(m)
    .filter(([, r]) => !r.mastered || !!r.recheckAt)
    .filter(([, r]) => (r.next || 0) <= end.getTime())
    .sort((a, b) => (b[1].wrong || 0) - (a[1].wrong || 0) || (a[1].next || 0) - (b[1].next || 0))
    .map(([k]) => k);
}
// 错题本副标题：今天要复习几道，以及下一批什么时候到期（只有「今日到期 0 道」会让人觉得没安排）
function dueLine(list) {
  const rows = list || [];
  if (!rows.length) return '今日到期 <b>0</b> 道';
  const m = loadReviewState();
  const end = new Date(); end.setHours(23, 59, 59, 999);
  const endTs = end.getTime();
  const states = rows.map((r) => m[r.questionId]).filter((x) => x && !x.mastered);
  const due = states.filter((r) => (r.next || 0) <= endTs).length;
  if (due > 0) return `今日到期 <b>${due}</b> 道 · 重新作答`;
  const nextTs = states.map((r) => r.next || 0).filter((t) => t > endTs).sort((a, b) => a - b)[0];
  if (!nextTs) return '今日到期 <b>0</b> 道 · 暂无复习计划';
  const days = Math.ceil((nextTs - endTs) / 86400000);
  const d = new Date(nextTs);
  const label = days <= 1 ? '明天' : days <= 30 ? `${days} 天后` : `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return `今日到期 <b>0</b> 道 · 下次复习 ${label}`;
}

/* ---------- 练习现场（自动保存 / 恢复） ---------- */
let practiceState, grading;
const SESSION_KEY = 'sg_session_v1';
// 查阅笔记、收藏、错题或搜索结果时单独存放单题作答。正式练习即使只有一题也沿用原断点。
const LOOKUP_KEY = 'sg_lookup_session_v1';
const WRITING_KEY = 'sg_writing_drafts_v1';
function sessionList(key = SESSION_KEY) {
  try { return practiceState.readSessions(localStorage.getItem(key)); }
  catch { return []; }
}
function loadSession(key = SESSION_KEY, id) {
  if (key === WRITING_KEY) return sessionList(key).find(s=>s.kind==='writing'&&s.submissionId===id) || null;
  if (key === SESSION_KEY) {
    const all = sessionList();
    return all.find(s => id ? s.submissionId===id : (!s.subject || !notInScheme(s.subject))) || null;
  }
  try {
    const s = JSON.parse(localStorage.getItem(LOOKUP_KEY) || 'null');
    if (!s || s.kind !== 'lookup' || s.exam || !Array.isArray(s.ids) || s.ids.length!==1) return null;
    if (Date.now() - (s.ts || 0) > 3 * 86400000) return null;
    return s;
  } catch { return null; }
}
function hasLookupWork(P) {
  const a = P.answers?.[0];
  return !!(P.flagged?.[0] || hasSel(P.selected) || a?.confirmed || a?.text || a?.grade ||
    a?.ai || a?.chat?.length || a?.chatDraft);
}
function saveSession() {
  const P = S.practice;
  if (!P.open || !P.qs.length) return;
  try {
    // 只浏览题目时不产生进度，也不顶掉上一道单题的未完成作答。
    if (P.kind === 'lookup' && !hasLookupWork(P)) {
      clearSession();
      return true;
    }
    const saved = practiceState.serializeSession(P);
    if (P.kind === 'lookup') localStorage.setItem(LOOKUP_KEY,JSON.stringify(saved));
    else practiceState.writeSession(localStorage,P.kind==='writing'?WRITING_KEY:SESSION_KEY,P.submissionId,saved);
    return true;
  } catch (e) {
    toast(e.name==='QuotaExceededError' ? '本机空间不足，进度未保存。请先释放空间再退出。' :
      '进度未能保存，原有练习未覆盖。请先备份并重试。', 3600);
    return false;
  }
}
function clearSession() {
  try {
    const P = S.practice;
    if (P.kind === 'lookup') {
      // 只有退出/完成的是当前保存的那一次作答，才允许清掉它。
      const own = JSON.parse(localStorage.getItem(LOOKUP_KEY) || 'null');
      if (P.submissionId && own?.submissionId === P.submissionId) localStorage.removeItem(LOOKUP_KEY);
    } else practiceState.writeSession(localStorage,P.kind==='writing'?WRITING_KEY:SESSION_KEY,P.submissionId,null);
    return true;
  } catch { toast('无法更新续答列表，请稍后重试', 3200); return false; }
}
function hasWritingDraft(a) {
  const text = a?.text?.trim();
  return !!text && (!a.grade?.recorded || a.grade.answer !== text);
}
function archiveWriting(P) {
  const rows = P.qs.flatMap((q,i)=>hasWritingDraft(P.answers[i]) ? [{q, a:P.answers[i], i}] : []);
  if (!rows.length) return 0;
  const draft = {
    ...practiceState.serializeSession(P), kind:'writing',idx:0,answers:{},flagged:{},qCost:{},
    exam:false,deadline:0,limitSec:0,remaining:0,recorded:{},reviewUpdated:{},
    ids:rows.map(r=>r.q.id), paperIds:rows.map(r=>r.q.paperId ?? null),
    submissionId:P.kind==='writing' ? P.submissionId : 'writing-'+P.submissionId,
  };
  rows.forEach(({a,i},j)=>{
    draft.answers[j]=a;
    if (P.flagged[i]) draft.flagged[j]=true;
    if (P.qCost[i]) draft.qCost[j]=P.qCost[i];
  });
  // 先持久化原文，再关闭原练习。可重试，重复操作使用相同的草稿 ID。
  practiceState.writeSession(localStorage,WRITING_KEY,draft.submissionId,draft);
  return rows.length;
}
function writingLinks() {
  const drafts=sessionList(WRITING_KEY);
  return drafts.map(row=>`<button class="continue-card home-resume" data-act="resume-writing" data-session="${esc(row.submissionId)}">
    <span class="subject-ico">${iconFor('')}</span><span class="continue-main"><b class="continue-title">继续写作 · ${row.ids.length} 份草稿</b>
    <span class="continue-sub">${esc(row.title||row.subject||'主观题')} · ${esc(new Date(row.ts).toLocaleDateString('zh-CN'))}</span></span><span aria-hidden="true">›</span></button>`).join('');
}
function saveCurrentAnswer() {
  const P = S.practice;
  if (!P.qs.length) return;
  // 主观题的作答文本也要落盘，否则切题/退出就丢
  const box = document.querySelector('#grade-input');
  if (box && typeof box.value === 'string') {
    const cur = P.answers[P.idx] || {};
    P.answers[P.idx] = { ...cur, text: box.value };
  }
  const cur = P.answers[P.idx] || {};
  const draft = $('#ai-chat-input')?.value ?? cur.chatDraft ?? '';
  if (P.selected != null || P.confirmed || cur.text || cur.grade || P.ai || P.aiChat?.length || draft) {
    P.answers[P.idx] = { ...cur, selected: P.selected, confirmed: P.confirmed, feedback: P.feedback, ai: P.ai, chat: P.aiChat || [], chatDraft: draft, cached: P.aiCached };
  }
}
function loadAnswerState() {
  const P = S.practice;
  const a = P.answers[P.idx];
  P.selected = a?.selected ?? null;
  P.confirmed = !!a?.confirmed;
  P.feedback = a?.feedback || null;
  P.ai = a?.ai || '';
  P.aiChat = a?.chat || [];
  P.aiCached = !!a?.cached;
  const pending = P.tasks?.pending(P.idx);
  P.aiLoading = pending === 'explain' || pending === 'chat';
  P.gradeLoading = pending === 'grade';
  P.aiError = '';
}

/** 把当前题的停留时长累加进 P.qCost[idx]（切题/确认/交卷时调用） */
function tickQCost(pause = false) {
  practiceState.settleTime(S.practice, Date.now(), pause || document.hidden);
}
/** 取某题累计用时（毫秒） */
/** 毫秒 → 人话用时：<1s 用 0.x 秒，<60s 用 x 秒，否则 m 分 s 秒 */
function fmtCost(ms) {
  const n = Number(ms) || 0;
  if (n <= 0) return '—';
  if (n < 1000) return '不到 1 秒';
  const sec = n / 1000;
  if (sec < 60) return (sec < 10 ? sec.toFixed(1) : String(Math.round(sec))) + ' 秒';
  const m = Math.floor(sec / 60), r = Math.round(sec % 60);
  return r ? m + ' 分 ' + r + ' 秒' : m + ' 分';
}
function qCostOf(idx) {
  const P = S.practice;
  return Math.min(Number((P.qCost || {})[idx]) || 0, 30 * 60 * 1000);
}

/* ---------- AI 刷题班计划 ---------- */
const PLAN_KEY = 'sg_plan_v1';
function loadPlan() { try { return JSON.parse(localStorage.getItem(PLAN_KEY) || 'null'); } catch { return null; } }
function savePlan(v) { localStorage.setItem(PLAN_KEY, JSON.stringify(v)); S.plan = v; }
function buildPlan() {
  const days = Math.max(7, daysLeft());
  const rate = (S.stats && S.stats.rate) || 0;
  const weak = weakPoints();
  const stages = [
    { name: '理论速通', ratio: 0.30, focus: '基础方法 + 高频考点', desc: '打牢基础，建立解题框架' },
    { name: '题型强化', ratio: 0.30, focus: '薄弱题型专项 + 限时训练', desc: '把方法用到题上，提升正确率' },
    { name: '模块刷题', ratio: 0.25, focus: '整模块限时 + 错题复盘', desc: '提升速度与稳定性' },
    { name: '套题冲刺', ratio: 0.15, focus: '全真套卷 + 考场节奏', desc: '模拟考试，查漏补缺' },
  ];
  let cursor = 0;
  const fmt = (d) => `${d.getMonth() + 1}.${String(d.getDate()).padStart(2, '0')}`;
  for (const st of stages) {
    const len = Math.max(2, Math.round(days * st.ratio));
    const start = new Date(); start.setDate(start.getDate() + cursor);
    const end = new Date(); end.setDate(end.getDate() + Math.min(days, cursor + len - 1));
    st.range = `${fmt(start)} - ${fmt(end)}`;
    st.days = len;
    st.tasks = [
      `每日错题复习 ${Math.max(5, Math.round((S.stats?.wrong || 10) / 10))} 题`,
      `薄弱专项 10-15 题（${weak[0]?.name || '按模块轮换'}）`,
      `新题 ${S.profile.dailyGoal || 20} 题`,
    ];
    cursor += len;
  }
  const message = `你的当前正确率 ${rate}%，目标 ${S.profile.targetScore || 70} 分。建议先补 ${weak[0]?.name || '薄弱模块'}，每天 ${S.profile.minutes || 90} 分钟，按四阶段推进；每周日复盘一次，正确率连续 3 天低于 50% 就回退一个阶段。`;
  savePlan({ createdAt: Date.now(), days, stages, message, target: S.profile.targetScore || 70, minutes: S.profile.minutes || 90 });
}
function streakDays() {
  const arr = (S.stats && S.stats.last7) || [];
  const set = new Set(arr.map((x) => x.d));
  let n = 0; const d = new Date();
  for (;;) {
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!set.has(k)) break;
    n++; d.setDate(d.getDate() - 1);
  }
  return n;
}
function weakPoints() {
  const b = (S.stats && S.stats.byChapter) || [];
  return b.filter((x) => x.c >= 5).map((x) => ({ name: x.chapter, pct: Math.round((x.ok / x.c) * 100), total: x.c }))
    .sort((a, b2) => a.pct - b2.pct).slice(0, 3);
}
/**
 * 「最弱的一块」唯一口径：首页 / 学习统计 / 学习报告 都调这一个。
 * 之前三处各算一套（首页按考点、统计按模块顺序取了最后一个、报告按 c>=3），
 * 同一个用户能同时看到「判断推理 10% / 资料分析 0% / 数量关系」三个答案。
 * 这里统一：按模块正确率升序，样本 ≥ minN 才参评（默认 5 题，太少没意义）。
 */
function weakestModule(minN = 5) {
  const b = ((S.stats && S.stats.byChapter) || []).filter((x) => (x.c || 0) >= minN);
  if (!b.length) return null;
  const w = b.slice().sort((a, b2) => (a.ok / a.c) - (b2.ok / b2.c))[0];
  return { name: w.chapter, pct: Math.round((w.ok / w.c) * 100), total: w.c };
}

/**
 * 能力画像只有一个账本：首次测评（每模块 6 题的先验）+ 之后所有做题记录。
 * 模块正确率 = (W * prior + ok) / (W + c)，W = 6（首测六模块各 6 题）。
 * 该模块再刷 6 题，先验与记录各半；刷到 30 题，先验只占 1/6，记录说话。
 */
const ABILITY_W = 6;
function abilityOrder() {
  const by = (S.stats && S.stats.byChapter) || [];
  const has = new Set(by.map((x) => x.chapter));
  const d = S.diag || loadDiag();
  if (d?.subject === '事业编·公基' && Array.isArray(d.modules)) {
    for (const m of d.modules) has.add(m?.name);
  }
  const gj = ['法律常识', '综合常识', '经济常识', '科技常识', '人文常识', '地理国情', '公文写作'].filter((n) => has.has(n));
  return gj.length ? ['政治理论', ...gj] : ['政治理论', '常识判断', '言语理解与表达', '数量关系', '判断推理', '资料分析'];
}
function blendModules() {
  const by = (S.stats && S.stats.byChapter) || [];
  const d = S.diag || loadDiag();
  const prior = new Map();
  if (d && Array.isArray(d.modules)) for (const m of d.modules) prior.set(m.name, Number(m.rate) || 0);
  const hasDiag = prior.size > 0;
  return abilityOrder().map((name) => {
    const row = by.find((x) => x.chapter === name) || { c: 0, ok: 0 };
    const c = Number(row.c) || 0;
    const ok = Number(row.ok) || 0;
    const p = hasDiag ? prior.get(name) : null;
    const w = hasDiag && p != null ? ABILITY_W : 0;
    const nEff = c + w;
    const rate = nEff ? (w * p + ok) / nEff : 0;
    return {
      chapter: name,
      c, ok,
      prior: p, priorW: w,
      nEff,
      rate,
      done: nEff > 0,
      thin: c < 5,
      target: (typeof MOD_TARGET !== 'undefined' && MOD_TARGET[name]) || 70,
    };
  });
}
/** 样本够不够看画像：做过首测 → 够；否则至少 20 题且覆盖 ≥3 个模块 */
function abilityReady() {
  const d = S.diag || loadDiag();
  if (d && Array.isArray(d.modules) && d.modules.length) return { ready: true, why: 'diag' };
  const mods = blendModules().filter((m) => m.c > 0);
  const total = mods.reduce((s2, m) => s2 + m.c, 0);
  if (total >= 20 && mods.length >= 3) return { ready: true, why: 'records' };
  return { ready: false, total, mods: mods.length };
}
/** 画像估分：模块正确率均值（有先验的按融合后算） */
function abilityScore() {
  const mods = blendModules().filter((m) => m.done);
  if (!mods.length) return 0;
  return Math.round((mods.reduce((s2, m) => s2 + m.rate, 0) / mods.length) * 100);
}

/* ---------- 数据加载 ---------- */
// 首页、统计页与退出练习可能同时发起查询。只有最近的响应可以更新界面。
let statsRequest=0;
async function refreshStats() {
  const request=++statsRequest;
  try {
    const [stats,w]=await Promise.all([
      api('/api/records/stats' + (S.statsDays ? `?days=${S.statsDays}` : '')),
      api('/api/records/wrong?limit=1').catch(()=>null)
    ]);
    if (request!==statsRequest) return false;
    S.stats=stats;
    if (w) S.wrongTotal=Number(w.total)||0;
    return true;
  } catch { return false; }
}
async function loadHome() {
  const request=++statsRequest;
  const [subjects, stats, wrong] = await Promise.all([
    api('/api/subjects'), api('/api/records/stats'), api('/api/records/wrong?limit=1').catch(() => ({ total: 0 })),
  ]);
  S.subjects = subjects;
  if (request===statsRequest) {
    S.stats = stats;
    S.wrongTotal = Number(wrong.total) || 0;
  }
  // 时政不在首屏关键路径上：先放个占位，数据到了再补一次渲染
  S.politicsCount = 0;
  loadPolitics()
    .then((p) => {
      S.politicsCount = (p.items || []).length;
      const label = document.querySelector('#view [data-act="politics"] .quick-main i');
      if (S.tab === 'home' && label) label.textContent = S.politicsCount ? '共 '+S.politicsCount+' 篇' : '每周汇总';
    })
    .catch(() => { /* ignore */ });
}

/* ---------- 首页 ---------- */
/* 把「A项正确：…B项错误：…」这种解析切成结构化块；切不出来返回 null */
function splitAnalysis(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length < 40) return null;
  const re = /([A-H])\s*项?\s*(正确|错误)/g;
  let m;
  const hits = [];
  while ((m = re.exec(s))) {
    // 切分点回退到该标记所在句子的开头，避免把「…符合文段内容，故 A项错误」切成「故」
    const before = s.slice(0, m.index);
    const cut = Math.max(
      before.lastIndexOf('。'),
      before.lastIndexOf('；'),
      before.lastIndexOf(';'),
      before.lastIndexOf('，'),      // 「…，故A项错误」这类
      before.lastIndexOf(' '),
    );
    hits.push({ at: cut > 20 ? cut + 1 : m.index, letter: m[1], ok: m[2] === '正确' });
  }
  if (hits.length < 2) return null;
  const uniq = [];
  for (const h of hits) {
    if (uniq.length && Math.abs(h.at - uniq[uniq.length - 1].at) < 6) continue;
    uniq.push(h);
  }
  if (uniq.length < 2) return null;
  return uniq.map((h, i) => ({
    letter: h.letter,
    ok: h.ok,
    text: s.slice(h.at, i + 1 < uniq.length ? uniq[i + 1].at : s.length).trim(),
  }));
}


function renderDeepBlock(d) {
  if (!d) return '';
  const rows = [];
  if (d.kadian) rows.push(['考点', esc(d.kadian)]);
  if (d.fastest) rows.push(['秒杀', renderRichText(d.fastest)]);
  if (d.pitfalls) rows.push(['陷阱', renderRichText(d.pitfalls)]);
  if (d.askModel) rows.push(['题型识别', renderRichText(d.askModel)]);
  if (d.mother) rows.push(['母题', renderRichText(d.mother)]);
  if (!rows.length) return '';
  return `<details class="ana-deep"><summary><span>粉笔深度解析</span><em>展开 ›</em></summary>
    <div class="ana-deep-body">${rows.map(([k, v]) => `<div class="deep-row"><b>${k}</b><span>${v}</span></div>`).join('')}</div>
  </details>`;
}
/**
 * 把库里的 answer 统一转成字母（如 "2" → "C"，"0,2" → "AC"）。
 *
 * 库里 88.6% 的题 answer 存的是选项索引数字，不是字母。原来这里直接
 * String(q.answer).replace(/[^A-H]/g,'') —— 数字被抹成空串，于是回退到「见解析」，
 * 导致回顾页、错题详情里根本看不到正确答案是什么（答题时有 fb.correct 兜底才正常）。
 */
function answerToLetters(q) {
  const raw = q && q.answer;
  if (raw == null) return '';
  const s = String(raw).trim();
  if (!s) return '';
  // 已经是字母
  if (/^[A-Ha-h]+$/.test(s)) return s.toUpperCase();
  // 索引："0" / "2,3" / "[0,2]" / "[[0,2]]"
  const cleaned = s.replace(/[\[\]]/g, '');
  if (/^\d+(\s*,\s*\d+)*$/.test(cleaned)) {
    return cleaned.split(',').map((n) => 'ABCDEFGH'[Number(n.trim())] || '').join('');
  }
  return '';
}

function renderAnalysisBlock(q, fb, extraBtns, costMs) {
  const raw = materialText(q.analysis).trim();
  const rich = materialText(q.analysisHtml);
  const correctLetters = ((fb && fb.correct) || []).map((i) => 'ABCDEFGH'[i]).join('');
  const pickedLetters = ((fb && fb.selected) || []).map((i) => 'ABCDEFGH'[i]).join('');
  const blocks = splitAnalysis(raw);
  const head = `<div class="ana-h"><span>解析</span><span style="display:flex;gap:6px">${extraBtns || ''}</span></div>`;

  if (!raw && !rich) {
    const hasDeep = !!((S.deepCache || {})[q.id] || q.deep);
    const hint = hasDeep
      ? '这道题没有官方答案解析，往下看「进阶解析」——考点拆解、秒杀思路和易错点都在那里。'
      : '这道题还没有解析。点下面的「AI 讲题」可以让它换个说法讲一遍。';
    return `<div class="ana-card">${head}<div class="ana-line" style="color:var(--text-3)">${hint}</div></div>`;
  }
  if (!blocks) {
    return `<div class="ana-card">${head}<div class="ana-line" style="white-space:pre-wrap">${renderRichText(rich || raw)}</div></div>`;
  }
  const ansTxt = correctLetters || answerToLetters(q) || '见解析';
  const ansBlock = blocks.find((b) => b.letter === ansTxt[0]) || blocks.find((b) => !b.ok);
  // 多选题的第一个选择可能是对的，拆解只针对实际错选的那一项。
  const extraLetter = [...pickedLetters].find(ch=>!ansTxt.includes(ch));
  const pickedBlock = extraLetter ? blocks.find(b=>b.letter===extraLetter) : null;
  const isNeg = /错误的是|不属于|不包括|不符合|不正确|不能/.test(String(q.content || ''));
  const whyTitle = `为什么选 ${ansTxt}`;
  const pickedLabel = pickedBlock && pickedBlock.ok
    ? `${esc(pickedBlock.letter)} 为什么不算答案${isNeg ? '（它本身说法是对的，但题问的是「错误的」）' : ''}`
    : `${esc(extraLetter)} 错在哪里`;
  const full = `<div class="ana-line" style="white-space:pre-wrap">${renderRichText(rich || raw)}</div>`;
  const extra = [
    ansBlock && ansBlock.text.length > 20 ? `<div class="ana-line"><b>${esc(ansBlock.letter)} 为什么是答案：</b>${renderRichText(ansBlock.text)}</div>` : '',
    pickedBlock && pickedLetters && pickedLetters !== ansTxt ? `<div class="ana-line bad"><b>${pickedLabel}：</b>${renderRichText(pickedBlock.text)}</div>` : '',
  ].join('');
  for (const b of blocks) if (!b.text) return `<div class="ana-card">${head}${full}</div>`;
  return `<div class="ana-card">
    ${head}
    ${full}
    ${extra ? `<details class="ana-more"><summary><span>逐项拆解</span><em>展开 ›</em></summary>${extra}</details>` : ''}
  </div>`;
}

/* 这一轮最该记住的一点：按错题的共性给一句人话 */
const KP_STATS_KEY = 'sg_kp_stats';

function loadKpStats() {
  try { return JSON.parse(localStorage.getItem(KP_STATS_KEY) || '{}') || {}; } catch { return {}; }
}

function saveKpStats(m) {
  try { localStorage.setItem(KP_STATS_KEY, JSON.stringify(m)); } catch { /* ignore */ }
}

function kpRecord(name, done, right, subject) {
  if (!name || !done) return null;
  const m = loadKpStats();
  const cur = m[name] || { done: 0, right: 0 };
  const before = cur.done ? Math.round((cur.right / cur.done) * 100) : null;
  cur.done += done;
  cur.right += right;
  // 记下科目：同一个考点名在不同科目里都可能出现，按科目抽题时不能串科
  if (subject) cur.sub = subject;
  m[name] = cur;
  saveKpStats(m);
  const now = Math.round((cur.right / cur.done) * 100);
  return { name, rate: now, before, done: cur.done, right: cur.right };
}

/* ---------- 基础测评（能力画像） ---------- */
// 测评是「先验」：新装的头几天没有做题历史，每日任务只能瞎抽；
// 做完一次测评，引擎至少知道该先补哪几块。历史一旦攒够（考点 8 题），记录就顶掉它。
const DIAG_KEY = 'sg_diag_v1';
const DIAG_SKIP_KEY = 'sg_diag_skipped';
function loadDiag() {
  try { return JSON.parse(localStorage.getItem(DIAG_KEY) || 'null'); } catch { return null; }
}
function saveDiag(d) {
  try { localStorage.setItem(DIAG_KEY, JSON.stringify(d)); } catch { /* 存不下就只留内存 */ }
  S.diag = d;
}
function diagAgeDays() {
  const d = S.diag || loadDiag();
  if (!d || !d.at) return null;
  return Math.max(0, Math.floor((Date.now() - d.at) / 86400000));
}

// 考点权重：先看本机记录（够 8 题），不够再用测评结果。
// 返回按正确率升序（最弱的在前）。
function weakKpList(subject) {
  // 0.7 实验版：走能力引擎（θ + 难度先验 + 蒙对率，见 lab.js 的 __ENGINE2__），
  // 它有记录就优先；没记录（新装/刚升级还没回放完）再退回下面的老口径。
  const E2 = window.__ENGINE_ON__ && window.__ENGINE2__;
  if (E2 && E2.ready()) {
    const list = E2.weakList(subject, 40);
    if (list.length >= 3) {
      // 0.7 起（实验版）：出题不再纯按「最弱」排，而是按 ZPD（目标正确率 0.75）+ Thompson 探索。
      // 离线对照实验（tools/lab-policy.mjs）：最弱口径覆盖 32/75 个考点，ZPD+探索 +14%，纯随机也 +9.8%。
      // pick 只改「顺序与选谁」，配额和难度档仍走原来的逻辑。
      try {
        const order = E2.pick ? E2.pick(subject, Math.min(3, list.length)) : [];
        if (order.length) {
          const by = new Map(list.map((x) => [x.name, x]));
          const head = order.map((n) => by.get(n)).filter(Boolean);
          const rest = list.filter((x) => !order.includes(x.name));
          if (head.length) return head.concat(rest);
        }
      } catch { /* 挑不出来就用最弱口径 */ }
      return list;
    }
  }
  const out = new Map();
  const stats = loadKpStats() || {};
  for (const [name, s] of Object.entries(stats)) {
    if (!s || !s.done || s.done < 8) continue;
    if (subject && s.sub && s.sub !== subject) continue;
    if (subject && !s.sub) continue; // 老数据没记科目，宁可不猜
    out.set(name, { name, rate: s.right / s.done, n: s.done, src: 'record' });
  }
  const d = S.diag || loadDiag();
  for (const k of (d && d.kps) || []) {
    if (subject && k.sub && k.sub !== subject) continue;
    if (out.has(k.name)) continue;
    out.set(k.name, { name: k.name, rate: k.ok / Math.max(1, k.n), n: k.n, src: 'diag', sub: k.sub });
  }
  return [...out.values()].sort((a, b) => a.rate - b.rate);
}
// 正确率 → 难度档（对应 local-queries 的 XINGCE_DIFFICULTY）
function diffBandFor(rate) {
  return rate < 0.4 ? 'easy' : rate > 0.8 ? 'hard' : 'balanced';
}
// 0.7 实验版：难度档也按「离目标正确率差多少」调。
// 真机实测 ZPD 命中率只有 38%、平均预测正确率 56%（目标 75%）：考点挑对了，
// 但固定按 0.4/0.8 切档，弱考点里仍抽到偏难的题 → 预测正确率上不去。
// 这里改成：p̂ < 0.6 用 easy、0.6~0.9 用 balanced、> 0.9 用 hard，正式版走原逻辑。
function diffBandForKp(subject, chapter, rate) {
  const E2 = window.__ENGINE_ON__ && window.__ENGINE2__;
  if (E2 && E2.ready() && subject && chapter) {
    const p = E2.ability(`${subject}|${chapter}`);
    if (p != null) return p < 0.6 ? 'easy' : p > 0.9 ? 'hard' : 'balanced';
  }
  return diffBandFor(rate);
}

// 0.7 实验版：把这一轮作答喂给能力引擎（考点级 θ），正式版直接返回
function feedEngine(P) {
  const E2 = window.__ENGINE_ON__ && window.__ENGINE2__;
  if (!E2 || !P || !Array.isArray(P.qs)) return;
  const items = [];
  P.qs.forEach((q, i) => {
    const a = P.answers && P.answers[i];
    if (!q) return;
    const kp = q.kp || P.kp || '';
    if (!kp) return;
    if (!a || !a.confirmed || a.feedback?.ok == null) return;
    if (q.__fed) return;
    let oc = 0;
    try { oc = Array.isArray(q.options) ? q.options.length : JSON.parse(q.options || '[]').length; } catch { oc = 0; }
    items.push({
      kp, sub: P.subject || q.subject || '', chapter: q.chapter, type: q.type, qid: q.id,
      optionCount: oc, y: a.feedback && a.feedback.ok ? 1 : 0, ts: Date.now(),
    });
  });
  if (items.length) { try { E2.recordAnswered(items); } catch { /* 实验功能失败不影响正常流程 */ } }
}

function kpRate(name) {
  const cur = loadKpStats()[name];
  if (!cur || !cur.done) return null;
  return Math.round((cur.right / cur.done) * 100);
}

function kpBadge(name) {
  const r = kpRate(name);
  if (r == null) return '';
  return '<span class="kp-badge">' + r + '%</span>';
}

function kpHtml(kp) {
  if (!kp) return '';
  const delta = kp.before == null ? '' : kp.rate > kp.before ? ' <span class="kp-up">↑' + (kp.rate - kp.before) + '</span>' : kp.rate < kp.before ? ' <span class="kp-up flat">↓' + (kp.before - kp.rate) + '</span>' : '';
  const tone = kp.rate >= 80 ? 'good' : kp.rate >= 50 ? 'mid' : 'bad';
  return '<div class="round-kp"><div class="round-kp-h"><span>考点 · ' + esc(kp.name) + '</span><b class="kp-' + tone + '">掌握度 ' + kp.rate + '%' + delta + '</b></div><div class="round-kp-bar"><i style="width:' + kp.rate + '%"></i></div><div class="card-sub">累计 ' + kp.done + ' 题 · 对 ' + kp.right + ' 错 ' + (kp.done - kp.right) + '</div></div>';
}

function roundInsight(P) {
  const wrongs = P.qs.filter((q, i) => P.answers[i]?.confirmed && P.answers[i].feedback?.ok === false);
  const scored = P.qs.filter((q,i)=>P.answers[i]?.confirmed && P.answers[i]?.feedback?.ok!=null).length;
  if (scored<P.qs.length && !wrongs.length) return {text:scored?'已判分的 '+scored+' 道题都答对了。还有 '+(P.qs.length-scored)+' 道未计分。':'本轮没有可计分的作答。',rows:[]};
  if (!wrongs.length) return { text: '这一轮全对。可以换成更难的模块，或者去模考里练一次整卷。', rows: [] };
  const byChapter = new Map();
  wrongs.forEach((q) => { const k = q.chapter || '未分类'; byChapter.set(k, (byChapter.get(k) || 0) + 1); });
  const top = [...byChapter.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, n]) => ({ name, n }));
  const negCount = wrongs.filter((q) => /错误的是|不属于|不包括|不符合|不正确/.test(String(q.content || ''))).length;
  let text;
  if (negCount >= 2 && negCount >= wrongs.length * 0.4) {
    text = `「下列…<b>错误</b>的是」这类选非题，先把题干里的「错误」两个字圈出来再读选项 —— 你这一轮有 <b>${negCount} 道</b>错在这里。`;
  } else if (top[0] && top[0].n >= 2) {
    text = `<b>${esc(top[0].name)}</b>这一类错了 <b>${top[0].n} 道</b>，是这一轮最集中的失分点 —— 先把它这几道的解析读完，再往下做。`;
  } else {
    text = `这一轮错了 <b>${wrongs.length} 道</b>，分布比较散。把错的这几道点开重看一遍解析，比继续做新题划算。`;
  }
  return { text, rows: top };
}

function yesterdayStat() {
  const arr = (S.stats && S.stats.last7) || [];
  const d = new Date(); d.setDate(d.getDate() - 1);
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const hit = arr.find((x) => x.d === key);
  if (!hit || !Number(hit.c)) return null;
  return { n: Number(hit.c), rate: Math.round((Number(hit.ok) / Number(hit.c)) * 100) };
}

/** 近 7 天的账，首页「本周小结」用 */
function weekSummary() {
  const arr = (S.stats && S.stats.last7) || [];
  let n = 0, ok = 0, days = 0;
  for (const x of arr) {
    const c = Number(x.c) || 0;
    if (c > 0) { days++; n += c; ok += Number(x.ok) || 0; }
  }
  const rate = n ? Math.round((ok / n) * 100) : 0;
  let advice;
  if (!n) advice = '';
  else if (days <= 2) advice = ok===n ? '目前全部答对了，明天继续保持。' : '下次可以先回顾错题，再练新题。';
  else if (rate < 60) advice = '先看错题解析，再挑一个薄弱模块练习。';
  else if (rate < 80) advice = '可以选一个薄弱模块做专项练习。';
  else advice = '可以尝试限时练习，看看整卷用时。';
  return { n, ok, rate, days, advice };
}

/** 首页顶部的更新横幅：只盖题库和 App 两条，用户点过「暂不」就不再提 */
function renderUpdateBanner() {
  const h = S.updateHint;
  if (!h) return '';
  const muted = JSON.parse(localStorage.getItem('sg_update_mute') || '{}');
  const bits = [];
  if (h.tiku && muted.tiku !== h.tiku) bits.push(`题库 ${h.tiku}`);
  if (h.app && muted.app !== (h.appKey || h.app)) bits.push(`App ${h.app}`);
  if (!bits.length) return '';
  const ver = h.app || h.tiku;
  return `<div class="upd-banner">
    <span class="upd-banner-ico">${iconSvg('refresh', 16)}</span>
    <div class="upd-banner-main">
      <div class="upd-banner-t">有新版本可用</div>
      <div class="upd-banner-s">${esc(bits.join(' · '))}</div>
    </div>
    <button class="upd-banner-go" data-act="upd-banner-go" data-ver="${esc(ver)}">更新</button>
    <button class="upd-banner-x" data-act="upd-banner-close" data-ver="${esc(ver)}" aria-label="关闭">✕</button>
  </div>`;
}

const DAILY_NEW_BATCH = 30;
const REVIEW_BATCH = 15;

function pendingPosition(s) {
  return Math.max(1, Math.min((Number(s.idx)||0)+1,s.ids.length));
}
function homeSessions() {
  const all=sessionList();
  // 限时任务优先。切换考试组合只改变排序，不清除其他科目的真实进度。
  const rank=s=>s.exam ? 0 : s.subject && notInScheme(s.subject) ? 2 : 1;
  return all.sort((a,b)=>rank(a)-rank(b) || (a.exam && b.exam ? (a.deadline||0)-(b.deadline||0) : 0));
}
function timeHint(s) {
  const remaining = practiceState.remainingSeconds(s);
  return remaining>0 ? '剩余 '+fmtTime(remaining) : '已到时';
}
function watchHomeExam() {
  clearInterval(S.homeTimer);
  const clocks=$$('#view [data-home-deadline]');
  if (!clocks.length) return;
  function refresh() {
    let active=false;
    for (const el of clocks) {
      if (!el.isConnected) continue;
      const deadline=Number(el.dataset.homeDeadline);
      const remaining=practiceState.remainingSeconds({deadline});
      el.classList.toggle('urgent',remaining<=60);
      el.textContent=timeHint({deadline});
      if (remaining>0) active=true;
      else {
        const hero=el.closest('.resume-hero');
        if (hero && !hero.dataset.expired) {
          hero.dataset.expired='true';
          hero.querySelector('.hero-h1').textContent='考试时间已到';
          hero.querySelector('.hero-sub').textContent='保留已选答案，按原截止时间结算。';
          hero.querySelector('.hero-btn').textContent='交卷并查看结果';
        }
      }
    }
    if (!active || S.practice.open) clearInterval(S.homeTimer);
  }
  S.homeTimer=setInterval(refresh,1000);
  refresh();
}
function resumeHero(sessions, today, goal, tomorrow) {
  const [s,...others]=sessions;
  const n=pendingPosition(s);
  const done=Object.values(s.answers||{}).filter(a=>s.exam?hasSel(a?.selected)||!!a?.text?.trim():attempted(a)).length;
  const id=esc(s.submissionId);
  const action=s.exam ? (s.kind==='diag'?'继续测评':'继续考试') : '继续练习';
  const otherButton=x=>`<button class="continue-card home-resume" data-act="resume-other" data-session="${esc(x.submissionId)}">
    <span class="subject-ico">${iconFor('')}</span><span class="continue-main"><b class="continue-title">${esc(x.title||x.subject||'练习')}</b>
    <span class="continue-sub">第 ${pendingPosition(x)} / ${x.ids.length} 题${x.exam?` · <span data-home-deadline="${Number(x.deadline)||Number(x.ts)+(Number(x.remaining)||0)*1000}">${timeHint(x)}</span>`:''}</span></span><span aria-hidden="true">›</span></button>`;
  const cards=others.map(otherButton).join('');
  const other=others.length>1?`<details class="pending-list"><summary>其他未完成任务（${others.length}）</summary>${cards}</details>`:cards;
  const subject=String(s.subject||'').split('·').pop();
  const title=s.title||subject||'练习';
  return `<section class="home-hero resume-hero">
    <div class="hero-kick"><b>${s.exam?(s.kind==='diag'?'基础测评':'限时模考'):esc(subject||'上次练习')}</b>
      ${s.exam?`<span class="exam-remaining" data-home-deadline="${Number(s.deadline)||Number(s.ts)+(Number(s.remaining)||0)*1000}">${timeHint(s)}</span>`:`<span>本组已答 ${done} / ${s.ids.length} 题</span>`}</div>
    <h1 class="hero-h1">接着做第 <em>${n}</em> 题</h1>
    <div class="hero-sub">${esc(title)}${s.exam?' · 离开后仍计时':''}</div>
    <div class="hero-bar" role="progressbar" aria-label="本组作答进度" aria-valuenow="${Math.round(done*100/s.ids.length)}" aria-valuetext="本组已答 ${done} 题，共 ${s.ids.length} 题"><i style="width:${Math.min(100,done*100/s.ids.length)}%"></i></div>
    <button class="btn btn-primary btn-block hero-btn" data-act="resume-session" data-session="${id}">${action} · 第 ${n} / ${s.ids.length} 题</button>
    <button class="resume-new" data-act="another-practice">${S.browsing?'浏览其他科目':onlyWriting()?'另练一份材料':s.exam?'另开日常练习':'另开一组练习'}</button>
  </section>
  ${other}
  ${S.browsing||onlyWriting()?'':`<div class="card today-summary">
    <div class="summary-head"><b>今日学习</b><span>目标 ${goal} 题</span></div>
    <div class="summary-metrics"><div><b>${today}</b>已做</div><div><b>${Math.max(0,goal-today)}</b>还需练习</div><div><b>${tomorrow}</b>明日复习</div></div>
  </div>`}`;
}
function askAnotherPractice() {
  if (S.browsing) return openLibrary();
  const [s]=homeSessions();
  if (!s) return startDailyTask();
  const extra=!onlyWriting() && dailyRemaining()<=0 && !dueIds().length;
  sheet(`<div class="sheet-head"><b>另开一组练习？</b><button class="sheet-close" aria-label="关闭">✕</button></div>
    <p class="card-sub">${s.exam?(practiceState.remainingSeconds(s)>0?'原考试会保留在第 '+pendingPosition(s)+' 题，离开后仍会继续计时。':'原考试已到时，已选答案会保留到交卷。'):'原练习的答案、标记和当前题号都会保留。'}可在首页分别续答。</p>
    <button class="btn btn-primary btn-block pending-back" data-act="close-sheet">取消，留在首页</button>
    <button class="btn btn-ghost btn-block" data-act="keep-and-start">${extra?'保留进度，加练 10 题':'保留进度，另开一组'}</button>`);
}

function writingSubject(subject) {
  return subject==='公务员·申论' || subject==='事业编·综应';
}
function onlyWriting() {
  return !S.browsing && schemeSubjects().every(row=>writingSubject(row.subject));
}
async function startWriting(subject=dailySubject()) {
  if (S.dailyBusy || S.practice.open) return;
  S.dailyBusy=true;
  const tab=S.tab;
  const busy=busyShow('正在查找材料',esc(subject));
  try {
    const q=await writingQuestion(subject);
    if (tab!==S.tab || S.practice.open) return;
    if (!q) {
      sheet(`<div class="sheet-head"><b>暂无独立材料题</b><button class="sheet-close" aria-label="返回">✕</button></div>
        <p class="card-sub">可以按试卷查看材料与作答要求。</p>
        <button class="btn btn-primary btn-block pending-back" data-act="writing-papers" data-subject="${esc(subject)}">选一份试卷</button>`);
      return;
    }
    startPractice([q],subject.split('·').pop()+' · 材料练习',subject,'composition');
  } catch(e){toast('材料暂时未能读取，请重试。'+e.message)}
  finally { S.dailyBusy=false; busy.done(); }
}
function writingHero(onExam=false) {
  const subject=dailySubject().split('·').pop();
  const practice='<button class="btn btn-primary btn-block hero-btn" data-act="write-one">练一份材料</button>';
  return `<section class="home-hero resume-hero">
    <div class="hero-kick">${esc(subject)} · 主观题</div>
    <h1 class="hero-h1">${onExam?'按卷练习':'今天写一道题'}</h1>
    <div class="hero-sub">${onExam?'随机模考只对客观题判分。主观题可选原卷，按题查看材料和参考答案。':'阅读原文，写下作答。未批改的草稿可以留到下次。'}</div>
    ${onExam?'':practice}
    <button class="${onExam?'btn btn-primary btn-block hero-btn':'resume-new'}" data-act="writing-papers">选一套${esc(subject)}卷</button>
    ${onExam?'<button class="resume-new" data-act="profile">调整考试科目</button>':''}
  </section>`;
}
function browseHero() {
  return `<section class="home-hero resume-hero">
    <div class="hero-kick">自由浏览</div><h1 class="hero-h1">先选一科看看</h1>
    <div class="hero-sub">可以直接练题。确认考试和地区后，再安排每日任务。</div>
    <button class="btn btn-primary btn-block hero-btn" data-act="review-library">浏览全部题库</button>
    <button class="resume-new" data-act="setup-study">设置备考计划</button>
  </section>`;
}
function renderHome() {
  const today = todayCount();
  const goal = dailyGoal();
  const due = dueIds().length;
  const remain = dailyRemaining();
  const over = today > goal;
  const pct = Math.min(100, Math.round((today / goal) * 100));
  const weak = weakPoints();
  const weakMod = weakestModule(5);
  const topWeak = (weakMod && weakMod.name) || (weak[0] && weak[0].name) || '按模块轮换';
  // 今日重点：考点级（记录够 8 题用记录，否则用测评结果）。和上面「最弱的一块」重名的跳过，
  // 否则首页会连着两行都在说「判断推理」
  const kpFocus = (() => {
    try {
      return weakKpList(dailySubject()).slice().sort((x, y) => x.rate - y.rate)
        .filter((k) => k.name !== topWeak).slice(0, 2);
    } catch { return []; }
  })();
  const focusLine = kpFocus.length
    ? `今日重点：<b>${kpFocus.map((k) => esc(k.name)).join('、')}</b>${kpFocus[0].src === 'diag' ? '（测评给的）' : `（正确率 ${Math.round(kpFocus[0].rate * 100)}%）`}`
    : '';
  const yd = yesterdayStat();
  const pending = homeSessions();

  const review = remain ? Math.min(reviewQuota(),remain) : Math.min(due,REVIEW_BATCH);
  const fresh = Math.min(Math.max(0,remain-review),DAILY_NEW_BATCH);
  const subjects = fresh>0 ? quotaFor(fresh,true).map(p=>p.subject.split('·').pop()).join('、') : '';
  const progress = today || remain>DAILY_NEW_BATCH ? `已做 ${today} / ${goal} 题` : '已完成 0%';
  let title, sub, cta, act;
  if (review && fresh>0) {
    title = `本轮练 <em>${review+fresh}</em> 道`;
    sub = `复习 ${review} 道到期题 · ${esc(subjects)}新题 ${fresh} 道`;
    cta = '开始今日练习';
    act = 'daily-task';
  } else if (review) {
    title = `复习 <em>${review}</em> 道到期题`;
    sub = remain ? '优先复习已到期的题目' : '今日目标已完成';
    if (due>review) sub += ` · 共 ${due} 道到期`;
    cta = '开始复习';
    act = remain ? 'daily-task' : 'review-train';
  } else if (remain) {
    title = `${today ? '再练' : '先练'} <em>${fresh}</em> 道新题`;
    sub = `${esc(subjects)} · ${weakMod||weak.length ? '重点练习'+esc(topWeak) : '轮换练习各个模块'}`;
    cta = today ? '继续今日练习' : '开始今日练习';
    act = 'daily-task';
  } else {
    title = '今日目标已完成';
    sub = over ? `超出目标 ${today-goal} 题，明天继续` : '可以回顾错题，也可以再练一组。';
    cta = '再练 10 题';
    act = 'extra-practice';
  }
  const streak = streakDays();
  const tomorrow = reviewCountOn(1);
  if (tomorrow) sub += ` · 明天复习 ${tomorrow} 道`;
  if (streak>1) sub += ` · 已连续 ${streak} 天`;

  return `
  <div class="topline">
    ${examDateLink()}
    <span class="eyebrow" style="color:var(--text-3)">${new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}</span>
  </div>
  ${renderUpdateBanner()}
  ${pending.length ? resumeHero(pending, today, goal, tomorrow) : S.browsing ? browseHero() : onlyWriting() ? writingHero() : `
  <section class="home-hero" data-act="${act}">
    <div class="hero-kick">今日任务 <span>${progress}</span></div>
    <h1 class="hero-h1">${title}</h1>
    <div class="hero-sub">${sub}</div>
    <div class="hero-bar" role="progressbar" aria-label="今日进度" aria-valuenow="${pct}" aria-valuetext="今日已做 ${today} 题，目标 ${goal} 题"><i style="width:${pct}%"></i></div>
    <button class="btn btn-primary btn-block hero-btn" data-act="${act}">${cta}</button>
  </section>`}
  ${!S.browsing && !onlyWriting() && weakMod ? `<button class="home-alt" data-act="weak" data-name="${esc(weakMod.name)}" style="margin-top:12px"><span>最弱的一块：<b>${esc(weakMod.name)} ${weakMod.pct}%</b><i class="due-sub">${weakMod.total} 题</i></span><span class="home-alt-r">专项练 ›</span></button>` : ''}
  ${!S.browsing && !onlyWriting() && focusLine ? `<div class="home-yday"><span>${focusLine}</span><span data-act="diag-view" class="link-sm">看画像 ›</span></div>` : ''}
  ${yd ? `<div class="home-yday"><span>昨天</span><span>${yd.n < 5 ? `${yd.n} 题 · 刚起步` : `${yd.n} 题 · 正确率 ${yd.rate}%`}</span></div>` : ''}
  <div class="quick-row three">
    <button class="quick-card" data-act="politics">
      <span class="quick-ico" style="background:var(--primary-soft);color:var(--primary)">${iconSvg('target', 18)}</span>
      <span class="quick-main"><b>时政</b><i>${(() => { const n = S.politicsCount || 0; return n ? `共 ${n} 篇` : '每周汇总'; })()}</i></span>
    </button>
    <button class="quick-card" data-act="feishu">
      <span class="quick-ico" style="background:var(--amber-soft);color:var(--missed-text)">${iconSvg('book', 18)}</span>
      <span class="quick-main"><b>资料库</b><i>讲义·考点</i></span>
    </button>
    <button class="quick-card" data-act="exam-hub">
      <span class="quick-ico" style="background:var(--green-soft);color:var(--green)">${iconSvg('flag', 18)}</span>
      <span class="quick-main"><b>${onlyWriting()?'真题':'模考'}</b><i>${onlyWriting()?'按卷练习':S.browsing?'试卷浏览':'整卷·随机'}</i></span>
    </button>
  </div>
  ${(() => {
    const w = weekSummary();
    const links = `<div class="home-week-foot">
      <button data-act="stats">学习统计 ›</button>
      <button data-act="report">学习报告 ›</button>
    </div>`;
    if (!w.n) return `<section class="home-week">
      <div class="home-week-title">近期学习</div>
      <p class="empty-goal">${onlyWriting()?'在「回顾」查看已保存的草稿和批改记录。':'练完一题，查看近 7 天进度和正确率。'}</p>
      ${links}
    </section>`;
    const got = new Map(((S.stats && S.stats.last7) || [])
      .filter((x) => x && x.d)
      .map((x) => [String(x.d).slice(0, 10), x]));
    const arr = [];
    for (let i = 6; i >= 0; i--) {
      const dt = new Date();
      dt.setDate(dt.getDate() - i);
      const k = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      arr.push(got.get(k) || { d: k, c: 0, ok: 0 });
    }
    const maxC = Math.max(1, ...arr.map((x) => Number(x.c) || 0));
    const bars = `<div class="home-week-bars">${arr.map((x) => {
      const c = Number(x.c) || 0;
      const h = c ? Math.max(4, Math.round((c / maxC) * 40)) : 0;
      return `<div role="img" aria-label="${esc(x.d)} 完成 ${c} 题"><span class="home-week-slot"><span class="home-week-bar" style="height:${h}px"></span></span><i>${esc(String(x.d).slice(5))}</i></div>`;
    }).join('')}</div>`;
    return `<div class="home-week">
      <div class="home-week-head"><span class="home-week-title">近 7 天学习</span></div>
      <div class="home-week-nums">
        <div class="home-week-num"><b>${w.n}</b><span>做题</span></div>
        <div class="home-week-num"><b>${w.rate}%</b><span>正确率</span></div>
        <div class="home-week-num"><b>${w.days}</b><span>活跃天数</span></div>
      </div>
      ${bars}
      <div class="home-week-advice">${esc(w.advice)}</div>
      ${links}
    </div>`;
  })()}`;
}

/** 首页 AI 刷题班那行的副标题：有计划就报当前阶段进度，没有就写清楚它干什么 */
function planStageNow(p) {
  if (!p || !Array.isArray(p.stages) || !p.stages.length) return null;
  const used = Math.floor((Date.now() - (Number(p.createdAt) || Date.now())) / 86400000);
  let acc = 0;
  for (const st of p.stages) {
    acc += Number(st.days) || 0;
    if (used < acc) return st;
  }
  return p.stages[p.stages.length - 1];
}

function planHint() {
  const p = S.plan;
  if (!p || !Array.isArray(p.stages) || !p.stages.length) {
    return '按目标分和每天投入时间，排四阶段计划';
  }
  const st = planStageNow(p);
  const left = daysLeft();
  const parts = [];
  if (st) parts.push(st.name);
  parts.push(`目标 ${p.target} 分`);
  if (left > 0) parts.push(`剩 ${left} 天`);
  return parts.join(' · ');
}

/** AI 是否已经能用（至少一个智能体填了 key） */
function aiReady() {
  try {
    const arr = (S.agents || []).filter((x) => x && (x.api_key || x.api_key_masked));
    return arr.length > 0;
  } catch { return false; }
}

/** 点首页横幅 → 让用户选：现在更新题库 / 现在更新 App / 以后再说 */
function openUpdateChoice() {
  const h = S.updateHint || {};
  const rows = [];
  if (h.tiku) rows.push(`<button class="btn btn-primary btn-block" style="margin-bottom:8px" data-act="upd-do-tiku">更新题库（${esc(h.tiku)}）</button>`);
  if (h.app) rows.push(`<button class="btn btn-primary btn-block" style="margin-bottom:8px" data-act="upd-do-app">更新 App（${esc(h.app)}）</button>`);
  rows.push(`<button class="btn btn-ghost btn-block" data-act="upd-later">暂不提醒</button>`);
  sheet(`<div class="sheet-head"><b>有更新可用</b><button class="sheet-close">✕</button></div>
    <div class="card-sub" style="margin:-4px 0 14px">有匹配的增量包时优先使用，否则下载完整题库。App 下载后需要你点一下安装。</div>
    ${rows.join('')}`);
}
function iconFor(name) {
  return '<svg viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5Z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/></svg>';
}
const ICON_PATHS = {
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5Z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  chart: '<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/>',
  bot: '<rect x="4" y="7" width="16" height="13" rx="3"/><path d="M12 3v4"/><circle cx="9" cy="13" r="1"/><circle cx="15" cy="13" r="1"/><path d="M9 17h6"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".6" fill="currentColor" stroke="none"/>',
  save: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 19h16"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  lightbulb: '<path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.4.3.5.7.5 1.1v1h6v-1c0-.4.1-.8.5-1.1A6 6 0 0 0 12 3Z"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M12 3 2 21h20Z"/><path d="M12 9v5"/><circle cx="12" cy="17" r=".6" fill="currentColor" stroke="none"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 6"/><path d="M20 4v7h-7"/>',
  repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  cloud: '<path d="M17 18H7a4 4 0 0 1-.6-7.96A5.5 5.5 0 0 1 17.4 9.2 4.4 4.4 0 0 1 17 18Z"/><path d="M12 12v6"/><path d="m9.5 15.5 2.5 2.5 2.5-2.5"/>',
  download: '<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4 19h16"/>',
  sparkle: '<path d="M12 3.5 13.7 9l5.5 1.7-5.5 1.7L12 18l-1.7-5.6L4.8 10.7 10.3 9Z"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8Z"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h11l-1.8 3.5L16 11H5"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2"/><path d="M9 2h6"/>',
  shuffle: '<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>',
};
function iconSvg(name, size = 18) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}">${ICON_PATHS[name] || ICON_PATHS.book}</svg>`;
}
function descFor(name) {
  return { '公务员·行测': '言语·判断·资料·数量·常识', '公务员·申论': '归纳概括·综合分析·大作文', '事业编·职测': '言语·判断·资料·数量·常识', '事业编·综应': '归纳概括·案例分析·应用文', '事业编·公基': '政治·法律·经济·科技人文' }[name] || '';
}
function artDawn() {
  return `<svg class="banner-art" viewBox="0 0 220 150" aria-hidden="true"><defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FBE3BE"/><stop offset="1" stop-color="#F7F2E7"/></linearGradient></defs><rect width="220" height="150" fill="url(#sky)"/><circle cx="158" cy="48" r="22" fill="#EFA93D"/><circle cx="158" cy="48" r="30" fill="#EFA93D" opacity=".16"/><path d="M0 108 46 78 82 100 120 68 158 96 192 80 220 96V150H0Z" fill="#6F8AA6" opacity=".55"/><path d="M0 122 40 98 78 118 116 92 154 116 188 102 220 118V150H0Z" fill="#3E5C77"/><path d="M0 136 52 120 96 134 142 116 184 132 220 122V150H0Z" fill="#273F55"/></svg>`;
}

function artDesk() {
  return `<svg class="banner-art" viewBox="0 0 150 120" aria-hidden="true">
    <rect x="30" y="58" width="80" height="40" rx="4" fill="#E9DCC6"/>
    <rect x="38" y="50" width="80" height="40" rx="4" fill="#F7EFDF" stroke="#D9C9AE"/>
    <path d="M48 64h50M48 72h34M48 80h44" stroke="#B9A88D" stroke-width="2" stroke-linecap="round"/>
    <path d="M96 104l18-38" stroke="#2F4A66" stroke-width="5" stroke-linecap="round"/>
    <path d="M96 104l4-11 7 4-11 7Z" fill="#2F4A66"/>
    <circle cx="104" cy="50" r="9" fill="#EFA93D" opacity=".9"/>
    <path d="M104 41v-6M104 59v6M95 50h-6M113 50h6" stroke="#EFA93D" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}
function artClock() {
  return `<svg class="banner-art" viewBox="0 0 150 120" aria-hidden="true">
    <circle cx="75" cy="58" r="36" fill="#F7EFDF" stroke="#D9C9AE" stroke-width="2"/>
    <circle cx="75" cy="58" r="29" fill="#FFFDF8"/>
    <path d="M75 39v20l13 8" stroke="#2F4A66" stroke-width="3" stroke-linecap="round"/>
    <circle cx="75" cy="58" r="3" fill="#EFA93D"/>
    <path d="M36 30l6 6M114 30l-6 6" stroke="#EFA93D" stroke-width="3" stroke-linecap="round"/>
  </svg>`;
}
/* ---------- 题库 ---------- */
// 模块和考点的数量、已做进度及点击后的练习共用同一范围。
function libraryScope() { return S.lib.allYears ? '&year=all' : '&year=10&mock=0'; }
function libraryFilters() {
  return `<div class="chips" role="group" aria-label="练习范围">
    <button class="chip ${!S.lib.allYears?'active':''}" data-lib-scope="recent" aria-pressed="${!S.lib.allYears}">近十年真题</button>
    <button class="chip ${S.lib.allYears?'active':''}" data-lib-scope="all" aria-pressed="${!!S.lib.allYears}">全部可练</button>
  </div>`;
}
let libraryLoad=0;
async function openLibrary(subject) {
  const token=++libraryLoad;
  const valid = visibleSubjects().some((s) => s.subjectName === S.lib.subject);
  const next = subject || (valid ? S.lib.subject : defaultSubject());
  if (!next) { S.lib.view = 'subjects'; S.tab = 'library'; go('library'); return; }
  S.lib.subject = next;
  try { localStorage.setItem('sg_last_subject', next); } catch { /* ignore */ }
  S.lib.view = 'subjects';
  S.tab = 'library';
  $('#view').innerHTML = '<div class="spinner"></div>';
  // tab 高亮先切过去：否则等接口的 1–2 秒里底部还亮着「首页」，看着像没点动
  document.querySelectorAll('#tabbar .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'library'));
  try {
    const [chapters,categories,subjects] = await Promise.all([
      api('/api/chapters?subject=' + encodeURIComponent(next) + libraryScope()),
      api('/api/categories?subject=' + encodeURIComponent(next)),
      api('/api/subjects'),
    ]);
    if(token!==libraryLoad || S.lib.subject!==next || S.lib.view!=='subjects' || S.tab!=='library') return;
    S.subjects=subjects;
    S.lib.chapters = chapters || [];
    S.lib.categories = categories || [];
    go('library');
  } catch (e) {
    if(token!==libraryLoad || S.lib.subject!==next || S.lib.view!=='subjects' || S.tab!=='library') return;
    // 出错时必须把 spinner 换掉，否则整页永远停在那儿，看起来就是「题库打不开」
    toast(e.message);
    $('#view').innerHTML = `<div class="rp-card" style="padding:28px 18px;text-align:center">
      <div style="font-size:15px;font-weight:600;margin-bottom:8px">题库没打开</div>
      <div class="muted" style="font-size:13px;line-height:1.6;margin-bottom:16px">${esc(String(e.message || e))}</div>
      <button class="btn btn-primary" data-act="lib-retry">重试</button>
    </div>`;
  }
}
function renderLibrary() {
  if (S.lib.view === 'papers') return renderPapers();
  if (S.lib.view === 'search') return renderSearchPage();
  if (S.lib.view === 'keypoints') return renderKeypointsPage();
  const subject = S.lib.subject || defaultSubject();
  const subs = visibleSubjects();
  const groups = (S.lib.chapters || []).filter((g) => g.total > 0);
  const subj = S.subjects.find((x) => x.subjectName === subject) || {};
  const total = subj.questions ?? 0;
  const wrong = (S.stats && S.stats.wrong) || 0;
  const shortName = subject.split('·')[1] || subject;
  const fmt=n=>(Number(n)||0).toLocaleString('zh-CN');
  const scopeTotal=groups.reduce((sum,g)=>sum+g.total,0);
  const scopeDone=groups.reduce((sum,g)=>sum+g.done,0);
  // 展开过的模块（二级标题默认收起，像粉笔那样点开再看）
  const openGroups = S.lib.openGroups || (S.lib.openGroups = {});
  return `
  <div class="topline"><span class="eyebrow">题库</span><div class="lib-tools"><button class="icon-btn" data-act="search" aria-label="搜索题目">${iconSvg('search', 20)}</button><button class="profile-chip" data-act="profile">${S.browsing?'设置备考计划':esc(S.profile.examType)+' · '+esc(S.profile.province)} ›</button></div></div>
  <div class="lib-head">
    <h1 class="lib-title">按模块练习</h1>
    <div class="segmented seg-sm" role="group" aria-label="练习方式">
      <button class="${S.settings.recite ? '' : 'active'}" data-lib-mode="do" aria-pressed="${!S.settings.recite}">做题</button>
      <button class="${S.settings.recite ? 'active' : ''}" data-lib-mode="recite" aria-pressed="${!!S.settings.recite}">背题</button>
    </div>
  </div>
  ${S.settings.recite ? '<div class="lib-head-note">背题只收有答案的客观题，实际题量可能少于下方统计。</div>' : ''}
  <div class="lib-filters">
    <div class="chips" role="group" aria-label="科目">${subs.map((s) => `<button class="chip ${s.subjectName === subject ? 'active' : ''} ${notInScheme(s.subjectName) ? 'dim' : ''}" aria-pressed="${s.subjectName===subject}" data-lib-subject="${esc(s.subjectName)}">${esc(s.subjectName)}</button>`).join('')}</div>
    ${libraryFilters()}
  </div>
  <details class="lib-details">
    <summary class="lib-summary"><span>本范围已做 <b>${fmt(scopeDone)}</b> / ${fmt(scopeTotal)} 题</span><span class="lib-info">题量说明</span></summary>
    <div class="lib-head-sub">
      <b>${esc(subject)} · ${S.lib.allYears ? '全部可练' : '近十年真题'}</b>
      <p>${S.lib.allYears ? '包含其他年份和模拟题。' : '只统计近十年的真题，不含模拟题。'}各模块显示已做题数和可练题数。</p>
      <p>全科可练 ${fmt(total)} 题，已做 ${fmt(subj.done)} 题，可用套卷 ${fmt(subj.papers)} 份。</p>
      <p>题库去重后 ${fmt(subj.unique ?? total)} 题，未屏蔽 ${fmt(subj.unblocked ?? total)} 题。缺少有效答案等无法练习的题目不计入可练数。</p>
    </div>
  </details>
  ${!scopeTotal?'<div class="card-sub">当前范围没有可练题目，请切换练习范围。</div>':''}
  <div class="card module-card library-modules">
    ${groups.map((g) => {
      const dn = g.done;
      const pct = g.total ? Math.min(100, Math.round((dn / g.total) * 100)) : 0;
      const subs2 = (g.subs || []).filter((x) => x.total > 0 && x.name !== '全部');
      const open = !!openGroups[g.group];
      const caret = subs2.length
    ? `<button class="module-caret ${open ? 'open' : ''}" data-act="group" data-toggle-group="${esc(g.group)}" aria-expanded="${open}" aria-label="${open ? '收起' : '展开'}${esc(g.group)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5.5 16 12l-7 6.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`
    : '<span class="module-caret ghost"></span>';
      return `<div class="module-row">${caret}
        <button class="module-start" data-act="group" data-group="${esc(g.group)}" data-sub="全部">
          <span class="module-name">${esc(g.group)}</span>
          <span class="module-count ${dn ? 'has' : ''}">${fmt(dn)} / ${fmt(g.total)}</span>
          <span class="module-bar" aria-hidden="true"><i style="width:${pct}%"></i></span><span class="start-label">开练</span>
        </button>
      </div>${open ? subs2.map((x) => `<button class="module-row sub" data-act="group" data-group="${esc(g.group)}" data-sub="${esc(x.name)}">
        <span class="module-name">${esc(x.name)}</span><span class="module-count ${x.done ? 'has' : ''}">${fmt(x.done)} / ${fmt(x.total)}</span><span class="start-label">开练</span>
      </button>`).join('') : ''}`;
    }).join('') || '<div class="empty-state">暂无专项数据</div>'}
  </div>
  <div class="stats-row three" style="margin-top:14px">
    <button class="stat stat-link" ${wrong ? 'data-act="wrong-train"' : 'data-review-tab="wrong"'}><span class="stat-ico" style="background:var(--primary-soft);color:var(--primary)">${iconSvg('repeat', 18)}</span><span class="stat-txt"><b>${wrong?'错题再练':'错题本'}</b><span>${wrong ? wrong+' 道待巩固':'查看错题'}</span></span></button>
    ${writingSubject(subject)?`
    <button class="stat stat-link" data-act="write-one" data-subject="${esc(subject)}"><span class="stat-txt"><b>材料练习</b><span>写一道题</span></span></button>
    <button class="stat stat-link" data-act="writing-papers" data-subject="${esc(subject)}"><span class="stat-txt"><b>真题整卷</b><span>按卷作答</span></span></button>`:`
    <button class="stat stat-link" data-act="library-exam"><span class="stat-ico" style="background:var(--amber-soft);color:var(--missed-text)">${iconSvg('timer', 18)}</span><span class="stat-txt"><b>随堂测</b><span>10 题 · 限时</span></span></button>
    <button class="stat stat-link" data-act="subject-random"><span class="stat-ico" style="background:var(--green-soft);color:var(--green)">${iconSvg('shuffle', 18)}</span><span class="stat-txt"><b>随机 20 题</b><span>本${esc(shortName)} · 不计时</span></span></button>
    `}
  </div>
  <button class="paper-entry" data-act="papers">
    <div class="subject-ico">${iconFor('')}</div>
    <div class="continue-main"><div class="continue-title">按试卷练习</div><div class="continue-sub">整卷限时 · 按年份、省份、真题筛选</div></div>
    <span class="chev">›</span>
  </button>
  <button class="paper-entry" data-act="keypoints">
    <div class="subject-ico">${iconFor('')}</div>
    <div class="continue-main"><div class="continue-title">按考点练</div><div class="continue-sub">按真题考点专项突破 · 专攻一个，练完再换</div></div>
    <span class="chev">›</span>
  </button>
  <button class="paper-entry" data-act="custom-drill">
    <div class="subject-ico">${iconFor('')}</div>
    <div class="continue-main"><div class="continue-title">自定义刷题</div><div class="continue-sub">科目、题量、难度、年份都自己定 · 想练多少练多少</div></div>
    <span class="chev">›</span>
  </button>`;
}
/** 自定义刷题：科目 / 题量 / 难度 / 年份 四档，直接开练 */
function cdState() {
  const subject = (S.cd && S.cd.subject) || S.lib.subject || dailySubject();
  return {
    subject,
    n: (S.cd && S.cd.n) || 20,
    difficulty: (S.cd && S.cd.difficulty) || 'random',
    year: S.cd && S.cd.year != null ? S.cd.year : 10,
  };
}
function openCustomDrill(reopen) {
  const st = cdState();
  const subjects = ((S.subjects || []).map((x) => x && x.name).filter(Boolean));
  const list = subjects.length ? subjects : ['事业编·职测', '事业编·综应', '事业编·公基', '公务员·行测', '公务员·申论'];
  const chip = (k, v, cur, label) => `<button class="chip ${String(cur) === String(v) ? 'active' : ''}" data-act="cd-set" data-k="${k}" data-v="${v}">${label}</button>`;
  sheet(`<div class="sheet-head"><b>自定义刷题</b><button class="sheet-close">✕</button></div>
    <div class="filter-label">科目</div>
    <div class="chips">${list.map((x) => chip('subject', esc(x), st.subject, esc(x))).join('')}</div>
    <div class="filter-label">题量</div>
    <div class="chips">${[10, 20, 30, 50].map((x) => chip('n', x, st.n, x + ' 题')).join('')}</div>
    <div class="filter-label">难度</div>
    <div class="chips">${chip('difficulty', 'random', st.difficulty, '随机')}${chip('difficulty', 'easy', st.difficulty, '易')}${chip('difficulty', 'balanced', st.difficulty, '中')}${chip('difficulty', 'hard', st.difficulty, '难')}</div>
    <div class="filter-label">年份</div>
    <div class="chips">${chip('year', 3, st.year, '近 3 年')}${chip('year', 5, st.year, '近 5 年')}${chip('year', 10, st.year, '近 10 年')}${chip('year', 0, st.year, '全部')}</div>
    <div class="card-sub" style="margin:10px 0 12px">会抽 ${st.n} 道 ${esc(st.subject)}${st.difficulty === 'random' ? '' : ' · ' + { easy: '易档', balanced: '中档', hard: '难档' }[st.difficulty]}，年份${st.year ? '近 ' + st.year + ' 年' : '不限'}。</div>
    <button class="btn btn-primary btn-block" data-act="cd-start">开始做题（${st.n} 题）</button>`);
  if (reopen) return;
}
function startCustomDrill() {
  const st = cdState();
  closeSheet();
  const url = `/api/practice?subject=${encodeURIComponent(st.subject)}&n=${st.n}&custom=1&mock=0&year=${st.year}&difficulty=${st.difficulty}`;
  startPracticeByUrl(url, `自定义 ${st.n} 题`, st.subject, 'custom');
}
function openKeypoints(subject) {
  if (subject) S.lib.subject = subject;
  S.lib.view = 'keypoints';
  S.tab = 'library';
  S.lib.kps = [];
  S.lib.kpLoading = true;
  const want = S.lib.subject;
  go('library');
  const token=++libraryLoad;
  api('/api/keypoints?subject=' + encodeURIComponent(want) + libraryScope())
    .then((list) => {
      if (token!==libraryLoad || S.lib.subject !== want) return;
      S.lib.kps = Array.isArray(list) ? list : [];
      S.lib.kpCount = S.lib.kps.length;
    })
    .catch(() => { if (token===libraryLoad && S.lib.subject === want) toast('考点加载失败，请重试'); })
    .finally(() => { if(token!==libraryLoad)return; S.lib.kpLoading = false; if (S.lib.view === 'keypoints' && S.tab==='library') go('library'); });
}
function renderKeypointsPage() {
  const kps = S.lib.kps || [];
  const loading = S.lib.kpLoading;
  const subject = S.lib.subject || defaultSubject();
  const subs = visibleSubjects();
  const withKp = S.lib.kpSubjects || {};
  // 考点按「一级模块」分组显示：以前模块和考点平铺在一起只按题量排，
  // 用户分不清哪个是模块哪个是考点（报告里 P0-3）
  const groupOf = new Map();
  for (const g of (S.lib.chapters || [])) {
    for (const s of (g.subs || [])) for (const l of (s.leaves || [])) if (!groupOf.has(l.name)) groupOf.set(l.name, g.group);
  }
  const buckets = new Map();
  // 章节级伪考点（职测·判断推理 这种）不是真考点，不进列表
  const MODNAME = /^(职测|行测|公基)·/;
  for (const k of kps) {
    if (MODNAME.test(String(k.name || ''))) continue;
    const gname = k.group || groupOf.get(k.name) || '其他考点';
    if (!buckets.has(gname)) buckets.set(gname, []);
    buckets.get(gname).push(k);
  }
  const groups = [...buckets.entries()]
    .map(([name, list]) => ({ name, list: list.slice().sort((a, b) => (b.questions || 0) - (a.questions || 0)), total: list.reduce((s, x) => s + (x.questions || 0), 0) }))
    .sort((a, b) => b.total - a.total);
  const open = S.lib.openKpGroups || (S.lib.openKpGroups = {});
  const max = Math.max(1, ...kps.map((k) => k.questions || 0));
  return `<div class="subpage-head"><button class="icon-btn" data-act="back-library">‹</button><div class="subpage-title">按考点练</div><span style="width:38px"></span></div>
  <div class="chips nowrap" style="margin:0 0 12px">${subs.map((s) => `<button class="chip ${s.subjectName === subject ? 'active' : ''} ${withKp[s.subjectName] === 0 ? 'dim' : ''}" data-kp-subject="${esc(s.subjectName)}">${esc(s.subjectName)}</button>`).join('')}</div>
  ${libraryFilters()}
  <div class="hint" style="margin:0 2px 12px">一道题可以对应多个考点，进度按每个考点单独统计。</div>
  ${loading ? '<div class="spinner"></div>' : kps.length ? `<div class="card" style="padding:6px 14px">${groups.map((g) => {
    const isOpen = open[g.name] !== false;
    return `<div class="kp-group">
      <div class="kp-group-head" data-toggle-kp="${esc(g.name)}">
        <span class="kp-group-tri ${isOpen ? 'open' : ''}"></span>
        <span class="kp-group-name">${esc(g.name)}</span>
        <span class="kp-group-num">${g.list.length} 个考点</span>
      </div>
      ${isOpen ? g.list.map((k) => {
        const dn = k.done || 0;
        const pct = k.questions ? Math.min(100, Math.round((dn / k.questions) * 100)) : 0;
        return `<div class="kp-row" data-kp="${esc(k.name)}">
          <div class="kp-main"><div class="kp-name">${esc(k.name)}</div><div class="kp-bar"><i style="width:${pct}%"></i></div></div>
          <div class="kp-num">${dn ? `${dn}/` : ''}${k.questions || 0} 题${kpBadge(k.name)}</div>
        </div>`;
      }).join('') : ''}
    </div>`;
  }).join('')}</div>` : `<div class="empty-state">${esc(subject)} 还没有考点数据<br><span class="card-sub" style="display:inline-block;margin-top:6px">可以在上面换个科目，或先用「按试卷练习」</span></div>`}
  `;
}
function openSearch() {
  S.lib.view = 'search';
  S.tab = 'library';
  S.search = { q: '', list: [], scope: 'all', year: '' };
  go('library');
  const input = $('#search-input');
  setTimeout(() => {
    // 快速进入做题或打开弹层时，不要让背后的搜索框重新唤起键盘。
    if (input?.isConnected && !S.practice.open && $('#sheet')?.hidden && $('#onboard')?.hidden) input.focus();
  }, 80);
}
/** 关键词高亮（先把 HTML 转义，再包 <mark>，避免注入） */
function hlSearch(text, kw) {
  const safe = esc(String(text || ''));
  const k = String(kw || '').trim();
  if (!k) return safe;
  const pat = esc(k).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return safe.replace(new RegExp(pat, 'gi'), (m) => `<mark class="kw">${m}</mark>`);
  } catch {
    return safe;
  }
}
function searchResultRows() {
  const list = S.search.list || [];
  const kw = S.search.q || '';
  return list.map((x) => {
    const stemHit = x.inStem !== 0;
    const anaHit = !!x.inAnalysis;
    const snip = anaHit ? String(x.snippet || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
    return `<div class="paper-item" data-act="search-open" data-id="${esc(String(x.id))}">
      <div class="paper-top"><span class="tag">${esc(x.subject || '')}</span>${stemHit ? '<span class="tag ok">题干命中</span>' : ''}${anaHit ? '<span class="tag">解析命中</span>' : ''}${x.hasAnalysis ? '' : '<span class="tag warn">暂无解析</span>'}</div>
      <div class="paper-title">${hlSearch(materialText(x.content).slice(0, 110), kw)}</div>
      ${snip ? `<div class="search-snip">${hlSearch(snip.slice(0, 120), kw)}</div>` : ''}
      <div class="paper-meta">${esc(x.paper || '')}${x.chapter ? ' · ' + esc(x.chapter) : ''}</div>
    </div>`;
  }).join('');
}
function renderSearchPage() {
  const q = S.search.q || '';
  const list = S.search.list || [];
  const sc = S.search.scope || 'all';
  const yr = S.search.year || '';
  const curSub = S.lib.subject || '';
  return `<div class="subpage-head"><button class="icon-btn" data-act="back-library">‹</button><div class="subpage-title">搜索题目</div><span style="width:38px"></span></div>
  <div class="card" style="padding:10px"><input class="field" id="search-input" placeholder="搜题干或解析，如 乡村振兴、边际效用" value="${esc(q)}"><button class="btn btn-primary btn-block" style="margin-top:10px" data-act="search-run">搜索</button>
  <div class="chips" style="margin-top:10px">
    <button class="chip ${sc === 'all' ? 'active' : ''}" data-act="search-scope" data-v="all">全库</button>
    <button class="chip ${sc === 'subject' ? 'active' : ''}" data-act="search-scope" data-v="subject">只看${esc((curSub.split('·')[1] || '当前科目'))}</button>
    ${['近3年', '近5年'].map((t, i) => `<button class="chip ${yr === String(i === 0 ? 3 : 5) ? 'active' : ''}" data-act="search-year" data-v="${i === 0 ? 3 : 5}">${t}</button>`).join('')}
  </div></div>
  <div id="search-results" style="margin-top:12px">${q ? (list.length ? searchResultRows() : '<div class="empty-state">没有找到匹配题目</div>') : '<div class="empty-state">题干和解析都会搜；结果可直接打开做题</div>'}</div>`;
}
function updateSearchFilters() {
  for (const field of ['scope', 'year']) {
    for (const chip of document.querySelectorAll('#view [data-act="search-' + field + '"]')) {
      const selected = chip.dataset.v === S.search[field];
      chip.classList.toggle('active', selected);
      chip.setAttribute('aria-pressed', String(selected));
    }
  }
  runSearch(true);
}
async function runSearch(filterChanged = false) {
  const results = $('#search-results');
  if (!results) return;
  const q = ($('#search-input')?.value || '').trim();
  const search = S.search;
  const request = search.request = (search.request || 0) + 1;
  const current = () => search === S.search && search.request === request && results.isConnected;
  search.q = q;
  search.list = [];
  if (!q) {
    results.innerHTML = '<div class="empty-state">题干和解析都会搜；结果可直接打开做题</div>';
    if (!filterChanged) toast('请输入关键词');
    return;
  }
  results.innerHTML = '<div class="spinner"></div>';
  try {
    const p = new URLSearchParams({ q, limit: '40' });
    if (search.scope === 'subject' && S.lib.subject) p.set('subject', S.lib.subject);
    if (search.year) p.set('year', search.year);
    const d = await api('/api/search?' + p.toString());
    if (!current()) return;
    search.list = d.list || [];
    results.innerHTML = search.list.length ? searchResultRows() : '<div class="empty-state">没有找到匹配题目</div>';
  } catch (e) {
    if (current()) results.innerHTML = '<div class="empty-state">' + esc(e.message) + '</div>';
  }
}

async function loadPapers(opts = {}) {
  // 同一套列表现在有两个落地页：题库里的「按试卷练习」和考试 tab 的「真题整卷」。
  // host 决定渲染完后停在哪个 tab，也决定顶部返回箭头往哪走。
  const inExam = opts.host === 'exam';
  if (!S.lib.subject || !visibleSubjects().some((s) => s.subjectName === S.lib.subject)) S.lib.subject = defaultSubject();
  if (!S.lib.subject) { toast('暂无可用科目'); return; }
  S.lib.view = 'papers';
  S.examPapers = inExam;
  $('#view').innerHTML = '<div class="spinner"></div>';
  try {
    const subject=S.lib.subject;
    const [papers, categories, chapters, done, collections] = await Promise.all([
      api('/api/papers?subject=' + encodeURIComponent(S.lib.subject) + '&limit=2000'),
      api('/api/categories?subject=' + encodeURIComponent(S.lib.subject)),
      api('/api/chapters?subject=' + encodeURIComponent(S.lib.subject) + libraryScope()),
      api('/api/records/papers').catch(() => ({})),
      inExam ? [] : api('/api/collections?subject='+encodeURIComponent(subject)),
    ]);
    if (subject!==S.lib.subject || S.lib.view!=='papers' || inExam!==S.examPapers) return;
    S.lib.collections=collections||[];
    S.lib.papers = papers || [];
    S.lib.categories = categories || [];
    S.lib.chapters = chapters || [];
    S.lib.done = done || {};
    S.lib.filter = { region: '全部', year: '全部', kind: '全部' };
    S.lib.show = 80;
    go(inExam ? 'exam' : 'library');
  } catch (e) { toast(e.message); }
}
function yearOf(name) { const m = String(name).match(/(20\d{2})/); return m ? m[1] : '其他'; }
// 首页「模考」和考试 tab 的整卷入口都走这里：先清掉上一次的交卷结果/计划页，
// 再把整卷列表装进考试 tab，避免停在中途的模考成绩单上。
async function openExamPapers() {
  S.examResult = null;
  if (onlyWriting()) S.lib.subject=dailySubject();
  S.planView = false;
  await loadPapers({ host: 'exam' });
}
// 「分类」这一栏原来直接用数据库里的 papers.category，可那列是采集时粉笔的 label 名，
// 里�面混了三种维度：省份（福建/江苏/天津）、考试类型（事业单位/书记员/选调）、
// 联考类别（联考A类/C类），还有【辅警】这种带括号的 —— 摊在一排 chip 里根本没法用。
// 现在拆成两个互斥维度，全部从卷名现算：地区 + 卷型。
const REGION_NAMES = ['北京', '天津', '河北', '山西', '内蒙古', '辽宁', '吉林', '黑龙江', '上海', '江苏', '浙江', '安徽', '福建', '江西', '山东', '河南', '湖北', '湖南', '广东', '广西', '海南', '重庆', '四川', '贵州', '云南', '西藏', '陕西', '甘肃', '青海', '宁夏', '新疆'];
function regionOf(name) {
  const s = String(name || '');
  if (/国家公务员|国考|中央机关/.test(s)) return '国考';
  for (const p of REGION_NAMES) if (s.includes(p)) return p;
  if (/联考/.test(s)) return '联考';
  if (/事业单位|事业编/.test(s)) return '事业编统考';
  if (/省考/.test(s)) return '省考';
  return '其他';
}
function kindOf(name) {
  const s = String(name || '');
  if (/模拟|模考|预测|押题/.test(s)) return '模拟';
  return '真题';
}
/** 卷子来自哪个题库：只有华图卷单独标，粉笔是默认来源，不打扰视觉 */
function srcOf(p) {
  const c = String((p && p.category) || "");
  if (c === "huatu") return ' <span class="paper-src">来源 华图</span>';
  return '';
}
function renderPapers(opts = {}) {
  const inExam = opts.host === 'exam' || (opts.host == null && !!S.examPapers);
  const f = S.lib.filter;
  const uniq = (arr) => [...new Set(arr)];
  // 地区 chip 排序：统考/联考、浙江在前，其余按拼音（用户主要考浙江事业单位）
  const REGION_TOP = ['统考', '联考', '浙江', '全国'];
  const regionRank = (r) => { const i = REGION_TOP.indexOf(r); return i < 0 ? REGION_TOP.length + 1 : i; };
  const regions = ['全部', ...uniq(S.lib.papers.map((p) => regionOf(p.name))).sort((a, b) => regionRank(a) - regionRank(b) || a.localeCompare(b, 'zh'))];
  const years = ['全部', ...[...new Set(S.lib.papers.map((p) => yearOf(p.name)))].filter((y) => y !== '其他').sort((a, b) => Number(b) - Number(a)).slice(0, 7), '其他'];
  const kinds = ['全部', '真题', '模拟'];
  // 卷子列表也按「统考/联考 → 浙江 → 年份」排，最新、最像自己要考的放最前
  // 卷子列表：年份降序为主（2027 → 2015），同年里 统考/联考 → 浙江 优先
  const paperRank = (p) => {
    const n = String(p.name || '');
    const y = Number(yearOf(n)) || 0;
    let r = -y * 1000;
    if (/统考|联考/.test(n)) r -= 4;
    if (/浙江/.test(n)) r -= 2;
    return r;
  };
  const paperNames=new Set();
  const list = S.lib.papers
    .filter((p) => (f.region === '全部' || regionOf(p.name) === f.region) && (f.year === '全部' || yearOf(p.name) === f.year) && (f.kind === '全部' || kindOf(p.name) === f.kind))
    .sort((a, b) => paperRank(a) - paperRank(b) || b.questionCount-a.questionCount)
    // 同名卷（重复导入）只留一套，按题多的那套留
    .filter(p=>!paperNames.has(p.name) && paperNames.add(p.name));
  const chip = (key, val) => `<button class="chip ${f[key] === val ? 'active' : ''}" data-pf="${key}" data-val="${esc(val)}">${esc(val)}</button>`;
  return `
  ${inExam
    ? `<div class="subpage-head"><button class="icon-btn" data-act="back-exam">‹</button><div class="subpage-title">真题整卷</div><span style="width:38px"></span></div>`
    : `<div class="subpage-head"><button class="icon-btn" data-act="back-subject">‹</button><div class="subpage-title">筛选试卷</div><span style="width:38px"></span></div>`}
  <div class="filter-group"><div class="filter-label">科目</div><div class="chips nowrap">${visibleSubjects().map((x) => `<button class="chip ${S.lib.subject === x.subjectName ? 'active' : ''}" data-pf-subject="${esc(x.subjectName)}">${esc(x.subjectName)}</button>`).join('')}</div></div>
  <div class="card-sub" style="margin:-4px 0 10px">${esc(S.lib.subject)} · 共 ${list.length} 套<span class="lib-head-note">同名卷显示可练题数最多的一份</span></div>
  ${!inExam && S.lib.collections?.length ? '<details class="card"><summary>散题集合 · 分组练习</summary>'+S.lib.collections.map(p=>'<button class="btn btn-ghost btn-block" data-act="collection" data-id="'+p.id+'">'+esc(p.name)+' · '+p.questionCount+' 题</button>').join('')+'</details>' : ''}
  <div class="filter-group"><div class="filter-label">地区</div><div class="chips nowrap">${regions.map((c) => chip('region', c)).join('')}</div></div>
  <div class="filter-group"><div class="filter-label">年份</div><div class="chips nowrap">${years.map((y) => chip('year', y)).join('')}</div></div>
  <div class="filter-group"><div class="filter-label">卷型</div><div class="chips nowrap">${kinds.map((t) => chip('kind', t)).join('')}</div></div>
  <div class="paper-list">${list.slice(0, S.lib.show).map((p) => {
    const d = (S.lib.done || {})[p.id];
    const rate = d && d.n >= 3 ? Math.round((d.ok / d.n) * 100) : null;
    const qn = Number(p.questionCount || p.questions || 0);
    // 进过这份卷但没做满 → 「未完成 n/N」；做满了才叫「做过」。粉笔列表就是这么分的，
    // 我们之前只有「做过」，做到一半退出再回来根本认不出哪套没做完。
    const doneTag = !d ? '' : (qn && d.n < qn
      ? `<span class="tag warn">未完成 ${d.n}/${qn}</span>`
      : `<span class="tag done">做过 ${d.n} 题${rate == null ? '' : ` · ${rate}%`}</span>`);
    return `
    <div class="paper-item" data-act="paper" data-id="${p.id}" data-name="${esc(p.name || '')}" data-subject="${esc(p.subject || '')}">
      <div class="paper-top"><span class="tag">${esc(S.lib.subject)}</span><span class="tag ${kindOf(p.name) === '模拟' ? 'warn' : 'ok'}">${kindOf(p.name)}</span>${d ? doneTag : ''}<span class="paper-year">${yearOf(p.name)}</span></div>
      <div class="paper-title">${esc(p.name)}</div>
      <div class="paper-meta">${p.questionCount} 题${p.difficulty ? ` · 难度 ${p.difficulty}` : ''}${srcOf(p)}</div>
    </div>`; }).join('') || '<div class="empty-state">没有匹配的试卷</div>'}</div>
  ${list.length > S.lib.show ? `<button class="btn btn-ghost btn-block" data-act="more-papers" style="margin-top:12px">加载更多（已显示 ${Math.min(S.lib.show, list.length)} / ${list.length} 套）</button>` : ''}`;
}

/* ---------- 回顾 ---------- */
function itemShape(x, kind) {
  return { paperId:x.paperId??x.paper_id??null,blocked:!!x.blocked,questionId: x.questionId || x.question_id || x.id, content: materialText(x.content || x.prompt), subject: x.subject || '', chapter: x.chapter || '', note: x.note || '', time: x.time || '', type:x.type, answerIndex:x.answerIndex, answer: x.answer == null ? '' : String(x.answer), myAnswer: x.myAnswer == null ? '' : String(x.myAnswer), available: x.available !== false, costMs: x.costMs == null ? (x.cost_ms == null ? null : x.cost_ms) : x.costMs };
}
let reviewRequest = 0;
async function loadReview(tab, preserve = false) {
  const request = ++reviewRequest;
  S.review.tab = tab;
  S.tab = 'review';
  const current = () => request === reviewRequest && S.tab === 'review' && S.review.tab === tab;
  if (!preserve) $('#view').innerHTML = '<div class="spinner"></div>';
  try {
    const data = {};
    if (tab === 'wrong') {
      const d = await api('/api/records/wrong?limit=500');
      data.wrong = (d.list || d || []).map((x) => itemShape(x));
    } else if (tab === 'fav') {
      const d = await api('/api/favorites?limit=50');
      data.fav = (d.list || d || []).map((x) => itemShape(x));
    } else if (tab === 'essay') {
      const [st, d] = await Promise.all([api('/api/essays/stats'), api('/api/essays?limit=50')]);
      data.essayStats = st || {};
      data.essays = d.list || d || [];
    } else {
      const d = await api('/api/notes?limit=200');
      data.notes = (d.list || d || []).map((x) => itemShape(x));
    }
    if (!current()) return;
    Object.assign(S.review.data, data);
    if (preserve) refreshView(); else go('review');
  } catch (e) {
    if (current()) { refreshView(); toast(e.message); }
  }
}
// 错题列表里补一行「你选了 X · 正确答案 Y」——复习时最想回忆的就是这个
function answerHint(r) {
  const mine = answerToLetters({answer:r.myAnswer});
  const right = answerToLetters(r) || (Number.isInteger(r.answerIndex) ? 'ABCDEFGH'[r.answerIndex] : '');
  if (!mine && !right) return '';
  const multi = [2,3].includes(+r.type) || right?.length>1;
  const missing = mine && right && multi ? [...right].filter(c=>!mine.includes(c)) : [];
  const extra = mine && right ? [...mine].filter(c=>!right.includes(c)) : [];
  const mineClass = extra.length ? 'bad' : right ? 'ok' : '';
  return (mine ? `<span class="tag ${mineClass}">你选了 ${mine}</span>` : '<span class="tag">未记录选项</span>') +
    (missing.length ? `<span class="tag warn">漏选 ${missing.join('、')}</span>` : '') +
    (extra.length && multi ? `<span class="tag bad">错选 ${extra.join('、')}</span>` : '') +
    (right ? `<span class="tag ok">正确答案 ${right}</span>` : '');
}

/** 批改记录页：分数趋势 + 列表回看（批改全文存在 IndexedDB essays 里，离线可查） */
function essayBlock() {
  const st = S.review.data.essayStats || {};
  const list = S.review.data.essays || [];
  if (!list.length) {
    return '<div class="empty-state">还没有批改记录<br><span class="muted">做申论 / 综应主观题时，写完点「AI 批改」就会存到这里</span></div>';
  }
  const trend = (st.trend || []).slice(-12);
  const bars = trend.length
    ? `<div class="essay-trend">${trend.map((t) => `<i style="height:${Math.max(6, Math.min(100, Number(t.pct) || 0))}%" title="${esc(t.name || '')} ${t.pct == null ? '' : t.pct + '%'}"></i>`).join('')}</div>`
    : '';
  const bits = [`已批改 <b>${st.graded || list.length}</b> 篇`];
  if (st.avgPct != null) bits.push(`平均 <b>${st.avgPct}%</b>`);
  if (st.bestPct != null) bits.push(`最高 ${st.bestPct}%`);
  if (st.trend && st.trend.length > 1) bits.push(`最近 ${st.lastPct}%（首次 ${st.firstPct}%）`);
  const stat = `<section class="training-card"><div class="training-title">申论 / 综应批改</div><div class="training-sub">${bits.join(' · ')}</div>${bars}</section>`;
  const rows = list.map((r) => `<div class="list-item" data-act="essay-open" data-id="${esc(String(r.id))}">
      <div class="list-main"><div class="item-snippet">${esc(String(r.answer || '(未留作答)').slice(0, 80))}</div>
      <div class="item-bottom"><span class="tag">${esc(r.chapter || r.subject || '主观题')}</span>${r.score ? `<span class="tag ok">${esc(r.score)}</span>` : ''}<span class="tag">${esc(r.time || '')}</span></div></div></div>`).join('');
  return stat + `<div class="card list-card">${rows}</div>`;
}
function openEssayDetail(id) {
  const list = S.review.data.essays || [];
  const r = list.find((x) => String(x.id) === String(id));
  if (!r) { toast('记录不存在'); return; }
  const ans = esc(String(r.answer || '(未留作答)')).replace(/\n/g, '<br>');
  const body = esc(String(r.content || '')).replace(/\n/g, '<br>');
  sheet(`<div class="sheet-head"><div class="sheet-title">${esc(r.score || '批改记录')}</div><span class="sheet-close">✕</span></div>
    <div class="sheet-sub">${esc(r.chapter || r.subject || '')} · ${esc(r.time || '')}</div>
    <div class="grade-view"><div class="grade-view-t">我的作答</div><div class="grade-view-b">${ans}</div></div>
    <div class="grade-view"><div class="grade-view-t">批改</div><div class="grade-view-b">${body}</div></div>`);
}
function reviewSetting() {
  const on = S.settings.dropFixed!==false;
  return `<button class="training-foot row-toggle" role="switch" aria-checked="${on}" data-drop-fixed aria-label="做对的题自动移出错题本">
    <span>做对的题自动移出错题本</span><span class="switch ${on?'on':''}" aria-hidden="true"><i></i></span></button>`;
}

function emptyReview(tab, hasHistory) {
  const filtered=tab==='wrong' && !!S.review.chapter;
  const [title,detail]=tab==='fav' ? ['还没有收藏','在答题页点“收藏”，以后就能从这里回看题目。'] :
    tab==='notes' ? ['还没有笔记','在答题页点“笔记”，把解题思路记在题目旁。'] :
    filtered ? ['这个模块暂无可练的错题','清除筛选后，可以查看其他模块的错题。'] :
    hasHistory ? ['暂无可复练的错题','以下题目暂不可练，原作答记录仍然保留。'] :
    ['还没有错题','答错的题会自动收在这里。<br>先去题库选个模块，练几道试试。'];
  return `<section class="empty-note">
    <div class="empty-ico" aria-hidden="true">${iconSvg(tab==='fav'?'flag':'book',25)}</div>
    <h2>${title}</h2><p>${detail}</p>
    ${filtered ? '<button class="btn btn-primary btn-block" data-act="review-chap" data-c="">清除筛选</button>'
      : '<button class="btn btn-primary btn-block" data-act="review-library">去题库练习</button>'}
    ${tab==='wrong' ? reviewSetting() : ''}
  </section>`;
}

function reviewTraining(shown) {
  const available = shown.filter(r=>r.available!==false && r.questionId!=null);
  if (!available.length) return emptyReview('wrong',shown.length>0);
  const ids = new Set(available.map(r=>String(r.questionId)));
  const due = dueIds().filter(id=>ids.has(String(id))).length;
  const extra = shown.length-available.length;
  const label = S.review.chapter ? `「${esc(S.review.chapter)}」` : '错题本';
  return `<section class="training-card">
    <div class="training-title">${due ? '今日复习' : '错题训练'}</div>
    <div class="training-sub">${label}可练 <b>${available.length}</b> 道 · ${dueLine(available)}
      ${extra ? `<span> · 另有 ${extra} 道暂不可练</span>` : ''}</div>
    <button class="btn btn-primary btn-block" data-act="wrong-train">${due ? `开始今日复习（${Math.min(due,REVIEW_BATCH)} 道）` : '开始训练'}</button>
    ${reviewSetting()}
  </section>`;
}

function renderReview() {
  const tab = S.review.tab;
  const lookup = loadSession(LOOKUP_KEY);
  const tabs = [['wrong', '错题'], ['fav', '收藏'], ['notes', '笔记'], ['essay', '批改']];
  const head = `
  <div class="topline"><span class="eyebrow">回顾</span></div>
  <h1 class="page-title">复习与收藏</h1>
  ${writingLinks()}
  ${lookup ? `<button class="continue-card home-resume" data-act="resume-lookup">
    <span class="subject-ico">${iconFor('')}</span>
    <span class="continue-main"><b class="continue-title">继续单题练习</b>
      <span class="continue-sub">${esc(lookup.subject || lookup.title || '单题')}</span>
    </span><span aria-hidden="true">›</span></button>` : ''}
  <div class="segmented">${tabs.map(([k, t]) => `<button class="seg ${tab === k ? 'active' : ''}" data-review-tab="${k}" aria-pressed="${tab===k}">${t}</button>`).join('')}</div>`;
  if (tab === 'essay') return head + essayBlock();
  const raw = tab === 'wrong' ? S.review.data.wrong : tab === 'fav' ? S.review.data.fav : S.review.data.notes;
  // 同一道题可能在多套卷里都做错过 -> 按 questionId 去重，只留最近一条
  const seenQ = new Set();
  const list = (raw || []).filter((it) => {
    const id = it && (it.questionId != null ? it.questionId : it.question_id);
    if (id == null) return true;
    if (seenQ.has(id)) return false;
    seenQ.add(id);
    return true;
  }); // 组合外的错题也保留，只在列表中标灰。
  // 模块筛选：错题本里同一个模块（chapter）的题常常占一半以上，
  // 不给筛选就只能从头翻。只列出现 ≥2 次的模块，最多 6 个，避免 chips 铺满一屏。
  const chapCount = new Map();
  for (const it of list) {
    const c = (it && it.chapter) || '';
    if (c) chapCount.set(c, (chapCount.get(c) || 0) + 1);
  }
  const chapList = [...chapCount.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (S.review.chapter && (chapList.length < 2 || !chapList.some(([c]) => c === S.review.chapter))) S.review.chapter = '';
  const shown = tab === 'wrong' && S.review.chapter ? list.filter((it) => (it.chapter || '') === S.review.chapter) : list;
  const chapChips = tab === 'wrong' && chapList.length > 1
    ? `<div class="chips chap-chips"><button class="chip ${!S.review.chapter ? 'active' : ''}" data-act="review-chap" data-c="" aria-pressed="${!S.review.chapter}">全部 ${list.length}</button>${chapList.map(([c, n]) => `<button class="chip ${S.review.chapter === c ? 'active' : ''}" data-act="review-chap" data-c="${esc(c)}" aria-pressed="${S.review.chapter===c}">${esc(c)} ${n}</button>`).join('')}</div>`
    : '';
  const training = tab==='wrong' ? reviewTraining(shown) : '';
  if (!shown.length) return head+chapChips+(training||emptyReview(tab,false));
  return `${head}
  ${chapChips}
  ${training}
  ${tab === 'notes' && list.length ? `<button class="btn btn-ghost btn-block" style="margin-bottom:10px" data-act="note-search">搜索笔记</button>` : ''}
  <div class="card list-card">
    ${shown.map((r) => `<div class="list-item" data-act="open-q" data-id="${esc(r.questionId)}" data-paper="${esc(r.paperId||'')}">
      <div class="list-main"><div class="item-snippet">${r.available===false?'<span class="tag">'+(r.blocked?'仅回看':'已下架')+'</span> ':''}${esc(snippetText(r))}</div>
      <div class="item-bottom"><span class="tag">${esc(r.subject || '')}</span><span class="tag">${esc(r.chapter || '')}</span>${r.note ? `<span class="tag ok">有笔记</span>` : ''}${tab === 'wrong' ? answerHint(r) : ''}${r.costMs ? `<span class="tag">用时 ${esc(fmtCost(r.costMs))}</span>` : ''}</div></div></div>`).join('')}
  </div>`;
}

/* ---------- 考试 ---------- */
// 每道题给多少秒，直接决定「N 题 · M 分钟」对不对得上。
// 随机模考按科目计算秒数，展示和实际计时使用同一个取整规则。
function secPerQ(subject) {
  const s = String(subject || '');
  if (/行测|职测/.test(s)) return 55;
  if (/公基|综合知识/.test(s)) return 45;
  return 60;
}
function examDuration(n, subject) {
  return Math.max(60,Math.round(n*secPerQ(subject)/10)*10);
}
function examTimeLabel(seconds) {
  const min=Math.floor(seconds/60),sec=seconds%60;
  return sec ? min+' 分 '+sec+' 秒' : min+' 分钟';
}
function examPresets() {
  const subj = dailySubject();
  const mk = (no, title, n) => ({ no, title, meta: `${n} 题 · ${examTimeLabel(examDuration(n,subj))}`, n });
  const base = [mk('01', '热身小考', 10), mk('02', '稳步进阶', 20), mk('03', '综合耐力', 50)];
  if (S.profile.examType === '事业编' || S.profile.examType === '三支一扶') return base;
  return [...base, mk('04', '行测全真', 130)];
}
function renderExam() {
  if (S.examView === 'ability') return renderAbilityPage();
  if (S.examResult) return renderExamResult();
  if (S.planView) return renderPlan();
  if (S.diagResult) return renderDiagResult();
  // 整卷列表借住在考试 tab 里：它是最像真考试的东西，所以排第一，而不是塞进题库
  if (S.examPapers) return renderPapers({ host: 'exam' });
  const presets = examPresets();
  const weak = weakPoints();
  const last7 = ((S.stats && S.stats.last7) || []).filter((x) => x && x.d && x.c != null);
  const hist = loadExamHistory();
  return `
  <div class="topline"><span class="eyebrow">考试</span></div>
  ${S.browsing?`<h1 class="page-title">试卷练习</h1>
    <section class="home-hero resume-hero"><div class="hero-sub">先选真题整卷。设置备考科目后，可以按考试组合练习。</div>
    <button class="btn btn-primary btn-block hero-btn" data-act="exam-papers">查看试卷</button><button class="resume-new" data-act="setup-study">设置备考计划</button></section>`
    :onlyWriting()?writingHero(true):`
  <h1 class="page-title">模考</h1>
  <div class="card-sub" style="margin:-8px 0 16px">先独立作答，再看答案。每一次交卷都有自己的成绩单。</div>
  <section class="training-card exam-hero" style="cursor:pointer" data-act="exam-papers"><div class="training-kicker">首选</div><div class="training-title">真题整卷</div><div class="training-sub">按地区、年份挑一份真卷 · 按真题时长计时 · 交卷出成绩单</div><button class="btn btn-primary btn-block" data-act="exam-papers">选一份卷子</button></section>
  <section class="training-card" style="cursor:pointer" data-act="smart-paper"><div class="training-title">薄弱专项 · 智能组卷</div><div class="training-sub">${weak.length ? `${weak.map((w) => w.label || w.name).slice(0, 3).join(' / ')} · 15 题` : '先做几道题，系统会按正确率找薄弱点'}</div><button class="btn btn-ghost btn-block" data-act="smart-paper">${weak.length ? '按薄弱点组 15 题' : '去刷几题'}</button></section>
  ${(() => {
    const d = S.diag || loadDiag();
    const age = diagAgeDays();
    const ready = abilityReady();
    if (!d || !d.modules || !d.modules.length) {
      return `<button class="diag-card" data-act="diag-view"><span class="dc-ico">◎</span><span class="dc-main"><span class="dc-title">基础测评<span class="dc-tag">36 题 · 约 25 分钟</span></span><span class="dc-sub">做完才出六维画像${ready.ready ? '；现在样本够了，也能先看个粗判' : '，之后再做题会按弱项推'}</span></span><span class="dc-go">去测评 ›</span></button>`;
    }
    const w = ([...(d.modules || [])].sort((x, y) => x.rate - y.rate))[0];
    const stale = age != null && age >= 30;
    return `<button class="diag-card" data-act="diag-view"><span class="dc-ico">◎</span><span class="dc-main"><span class="dc-title">基础测评<span class="dc-tag">${age == null ? '已保存' : age === 0 ? '今天测的' : age + ' 天前'}</span></span><span class="dc-sub">最该补 ${esc(w.name)} ${Math.round(w.rate * 100)}%${stale ? ' · 已过一个月，建议重测' : ' · 点开看完整画像'}</span></span><span class="dc-go">看画像 ›</span></button>`;
  })()}
  <div class="section-head"><h2 class="section-title">随机组卷</h2><span class="muted" style="font-size:12px">不挑卷子，按题量直接开考</span></div>
  ${presets.map((p) => `<section class="exam-card"><div class="exam-top"><span class="exam-no">${p.no}</span><span class="module-count">${esc(p.meta)}</span></div><div class="exam-title">${p.title}</div><div class="exam-meta">${esc(S.profile.examName)} · 随机组卷</div><button class="btn btn-primary btn-block" data-act="exam" data-n="${p.n}">开始模考</button></section>`).join('')}
  `}
  ${hist.length ? (() => {
    const scores = hist.map((r) => (r.total ? (r.right / r.total) * 100 : 0));
    const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
    const best = Math.max(...scores);
    const lastOne = hist[hist.length - 1];
    const lastRate = lastOne && lastOne.total ? Math.round((lastOne.right / lastOne.total) * 100) : 0;
    const rows = hist.slice(-3).reverse().map((r) => {
      const sc = Math.round((r.right / (r.total || 1)) * 1000) / 10;
      const d = new Date(r.ts);
      const rate = r.total ? Math.round((r.right / r.total) * 100) : 0;
      return `<div class="hist-row"><div class="hist-main"><div class="hist-title">${esc(r.title || '模考')}</div><div class="hist-sub">${d.getMonth() + 1}/${d.getDate()} · ${esc(r.kind || '随机')} · ${r.total} 题 · 用时 ${fmtTime(r.used || 0)}</div></div><div class="hist-score"><b>${sc}</b><span>${r.right}/${r.total} · ${rate}%</span></div></div>`;
    }).join('');
    return `<div class="section-head"><h2 class="section-title">模考成绩单</h2><button class="section-more" data-act="exam-history">全部 ${hist.length} 次 ›</button></div>`
      + `<div class="card sum-strip">`
      + `<div class="sum-cell"><b>${Math.round(avg * 10) / 10}</b><span>平均分</span></div>`
      + `<div class="sum-cell"><b>${Math.round(best * 10) / 10}</b><span>最高分</span></div>`
      + `<div class="sum-cell"><b>${lastRate}%</b><span>最近一次</span></div>`
      + `<div class="sum-cell"><b>${hist.length}</b><span>已考次数</span></div>`
      + `</div>`
      + `<div class="card list-card">${rows}</div>`;
  })() : ''}
  ${trendCard(hist)}
  ${last7.length ? `<div class="section-head"><h2 class="section-title">近 7 天</h2></div><div class="card list-card">${last7.map((d) => `<div class="exam-row"><div class="subject-ico">${iconFor('')}</div><div class="subject-main"><div class="subject-title">${d.d}</div><div class="subject-sub">做题 ${Number(d.c) || 0} · 答对 ${Number(d.ok) || 0}</div></div><div class="weak-pct">${d.c ? Math.round(((Number(d.ok) || 0) / Number(d.c)) * 100) : 0}%</div></div>`).join('')}</div>` : ''}`;
}


/** 按年份 / 按省份聚合整卷成绩（只有 kind='整卷' 且带 year/region 的才算） */
function trendStats(hist, key) {
  const m = new Map();
  for (const r of hist) {
    const k = r && r[key];
    if (!k) continue;
    if (r.kind && r.kind !== '整卷') continue;
    const e = m.get(k) || { k, n: 0, right: 0, total: 0 };
    e.n++;
    e.right += r.right || 0;
    e.total += r.total || 0;
    m.set(k, e);
  }
  return [...m.values()]
    .map((x) => ({ ...x, score: x.total ? Math.round((x.right / x.total) * 1000) / 10 : 0 }))
    .sort((a, b) => (key === 'year' ? a.k - b.k : b.n - a.n || b.score - a.score));
}

function trendBars(list, key, max) {
  if (!list.length) return '<div class="card-sub">还没有可对比的整卷成绩</div>';
  const top = Math.max(1, ...list.map((x) => x.score));
  return '<div class="trend-bars">' + list.slice(0, max).map((x) => `<div class="trend-col" title="${esc(String(x.k))} · ${x.n} 场 · 平均 ${x.score} 分">
    <div class="trend-col-v">${Math.round(x.score)}</div>
    <div class="trend-col-bar" style="height:${Math.max(6, Math.round((x.score / top) * 56))}px"></div>
    <div class="trend-col-k">${esc(key === 'year' ? String(x.k).slice(2) + '年' : String(x.k))}</div>
  </div>`).join('') + '</div>';
}

function trendCard(hist) {
  const ys = trendStats(hist, 'year');
  const rs = trendStats(hist, 'region');
  if (!ys.length && !rs.length) return '';
  return `<div class="section-head"><h2 class="section-title">成绩趋势</h2><button class="section-more" data-act="exam-trend">按年份 / 省份 ›</button></div>
  <div class="card trend-card">
    <div class="trend-label">按年份 · 平均分</div>${trendBars(ys, 'year', 6)}
    <div class="trend-label" style="margin-top:14px">按省份 · 平均分</div>${trendBars(rs, 'region', 6)}
  </div>`;
}

function openExamTrend() {
  const hist = loadExamHistory();
  const ys = trendStats(hist, 'year');
  const rs = trendStats(hist, 'region');
  const row = (x, key) => `<div class="hist-row"><div class="hist-main"><div class="hist-title">${esc(String(x.k))}${key === 'year' ? ' 年' : ''}</div><div class="hist-sub">${x.n} 场 · 累计 ${x.total} 题 · 答对 ${x.right}</div></div><div class="hist-score"><b>${Math.round(x.score)}</b><span>平均分</span></div></div>`;
  sheet(`<div class="sheet-head"><b>成绩趋势</b><button class="sheet-close">✕</button></div>
    <div class="trend-label">按年份</div>
    <div style="max-height:32vh;overflow-y:auto">${ys.map((x) => row(x, 'year')).join('') || '<div class="card-sub">暂无</div>'}</div>
    <div class="trend-label" style="margin-top:12px">按省份</div>
    <div style="max-height:32vh;overflow-y:auto">${rs.map((x) => row(x, 'region')).join('') || '<div class="card-sub">暂无</div>'}</div>`);
}

function renderExamResult() {
  const R = S.examResult;
  if (!R) return '';
  const costs = R.costs || [];
  const modules = new Map();
  R.items.forEach(({ q, a }, i) => {
    if (a?.feedback?.ok === null) return;
    const key = q.chapter || '未分类';
    const m = modules.get(key) || { name: key, total: 0, right: 0, answered: 0, cost: 0, kps: new Map() };
    m.total++;
    m.cost += Number(costs[i]) || 0;
    if (hasSel(a?.selected)) m.answered++;
    const ok = !!a?.feedback?.ok;
    if (ok) m.right++;
    // 考点级下钻：同一模块里再按考点（question_keypoints）分一层
    const kp = q.kp || '';
    if (kp) {
      const k = m.kps.get(kp) || { name: kp, total: 0, right: 0 };
      k.total++; if (ok) k.right++;
      m.kps.set(kp, k);
    }
    modules.set(key, m);
  });
  const mods = [...modules.values()].sort((x, y) => (x.right / x.total) - (y.right / y.total));
  const rate = R.total ? Math.round((R.right / R.total) * 100) : 0;
  const unanswered = R.items.filter(({ a }) => a?.feedback?.ok !== null && !a?.lost && !hasSel(a?.selected)).length;
  const wrong = R.total - R.right - unanswered;
  const score = Math.round((R.right / (R.total || 1)) * 1000) / 10;   // 百分制
  const avgSec = R.total ? Math.round((R.used || 0) / R.total) : 0;
  // 历史对照：模块历史正确率 + 近 7 天趋势（来自 /api/records/stats）
  const hist = new Map(((S.stats && S.stats.byChapter) || []).map((x) => [x.chapter, x]));
  const last7 = (S.stats && S.stats.last7) || [];
  const trend = last7.slice(-7).map((d) => ({
    d: d.d, rate: d.c ? Math.round(((Number(d.ok) || 0) / Number(d.c)) * 100) : 0, n: Number(d.c) || 0,
  }));
  const trendMax = Math.max(1, ...trend.map((t) => t.n));
  // ---- 复盘：按模块分组，可只看错题 / 只看待定 ----
  const fgSet = new Set(R.flagged || []);
  const isBlank = (a) => a?.feedback?.ok !== null && !a?.lost && !hasSel(a?.selected);
  const isWrong = (a) => !isBlank(a) && a?.feedback?.ok === false;
  const pass = (it, i) => (reviewFilter === 'wrong' ? (isWrong(it.a) || isBlank(it.a)) : reviewFilter === 'flag' ? fgSet.has(i) : true);
  const wrongN = R.items.filter((it) => isWrong(it.a) || isBlank(it.a)).length;
  const groups = new Map();
  R.items.forEach((it, i) => {
    if (!pass(it, i)) return;
    const k = it.q.chapter || '未分类';
    const g = groups.get(k) || { name: k, list: [], right: 0, total: 0, kps: new Set() };
    g.list.push({ it, i });
    if (it.a?.feedback?.ok !== null) g.total++;
    if (it.a?.feedback?.ok) g.right++;
    if (it.q.kp) g.kps.add(it.q.kp);
    groups.set(k, g);
  });
  const gList = [...groups.values()].sort((x, y) => (x.right / x.total) - (y.right / y.total));
  const rowOf = ({ it, i }) => {
    const { q, a } = it;
    const fb = a?.feedback;
    const status = a?.lost ? '旧档未保存选项' : fb?.ok === null ? (grading.questionKind(q) === 'subjective' ? '待批改' : '不计分') : isBlank(a) ? '未答' : fb?.ok ? '正确' : '错误';
    const color = status === '正确' ? 'var(--green)' : status === '错误' ? 'var(--red)' : 'var(--text-3)';
    const costTxt = costs[i] ? fmtTime(Math.round(costs[i] / 1000)) : '—';
    const options = optionsOf(q);
    const review = grading.choiceFeedback({...fb,selected:a?.lost ? [] : a?.selected},options.length,isMultiOf(q));
    const opts = options.map((o, j) => {
      const {cls,label,picked} = review.options[j];
      const state = [picked ? '你的选择' : '',label!=='你的选择' ? label : ''].filter(Boolean);
      return `<div class="result-opt ${cls}"><b>${'ABCDEFGH'[j]}</b> ${renderOption(optRich(q, o, j))}${state.map(t=>' · '+t).join('')}</div>`;
    }).join('');
    return `<details class="card result-q" style="margin-bottom:8px">
      <summary style="cursor:pointer;list-style:none"><div class="paper-top"><span class="tag">第 ${it.number || i + 1} 题</span>${q.kp ? `<span class="tag kp">${esc(q.kp)}</span>` : ''}${fgSet.has(i) ? '<span class="tag flag">待定</span>' : ''}<span class="tag" style="color:${color}">${status}</span><span class="tag">${costTxt}</span></div><div class="subject-title" style="margin-top:8px">${esc(materialText(q.content).replace(/\s+/g, ' ').slice(0, 70))}${String(q.content || '').length > 70 ? '…' : ''}</div></summary>
      <div class="q-stem" style="margin-top:12px">${q.sourceTag ? `<span class="q-src">${esc(q.sourceTag)}</span>` : ''}${safeHtml(blankify(materialText(q.contentHtml || esc(q.content || ''))))}</div>${renderMaterial(q)}${opts}<div class="explain" style="margin-top:12px"><h4>解析</h4><p>${renderRichText(materialText(q.analysisHtml || q.analysis || '暂无解析'))}</p></div>
    </details>`;
  };
  const reviewHtml = gList.length ? gList.map((g) => `<section class="rv-group">
      <div class="rv-head">
        <div><div class="rv-name">${esc(g.name)}</div><div class="rv-meta">${g.total} 题 · 答对 ${g.right} · ${g.total ? Math.round((g.right / g.total) * 100)+'%' : '不计分'}${g.kps.size > 1 ? ` · ${g.kps.size} 个考点` : ''}</div></div>
        <button class="chip" data-act="review-kp" data-chapter="${esc(g.name)}">练这个考点</button>
      </div>
      ${g.list.map(rowOf).join('')}
    </section>`).join('') : '<div class="empty-state">这个筛选下没有题目</div>';
  return `<div class="subpage-head"><button class="icon-btn" data-act="exam-result-back">‹</button><div class="subpage-title">考试报告</div><span style="width:38px"></span></div>
  <div class="card-sub" style="margin:-6px 0 14px">${esc(R.title)} · 用时 ${fmtTime(R.used)} · 平均每题 ${fmtTime(avgSec)}${R.fromHistory ? ' · 历史成绩' : ''}</div>
  <div class="card" style="text-align:center;padding:20px 16px 16px">
    <div style="font-size:44px;font-weight:780;letter-spacing:-.04em;line-height:1">${score}<span style="font-size:18px;font-weight:600;color:var(--text-3)"> / 100</span></div>
    <div class="card-sub" style="margin-top:6px">答对 ${R.right} · 答错 ${wrong} · 未答 ${unanswered}</div>
    <div style="display:flex;gap:2px;margin-top:16px;align-items:flex-end;height:44px">${trend.length ? trend.map((t) => `<div style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:3px" title="${t.d} · ${t.n} 题 · ${t.rate}%"><div style="width:100%;background:var(--primary);opacity:${0.35 + 0.65 * (t.rate / 100)};height:${Math.max(6, Math.round((t.n / trendMax) * 40))}px;border-radius:3px 3px 0 0"></div><span style="font-size:10px;color:var(--text-3)">${String(t.d).slice(5)}</span></div>`).join('') : '<div class="card-sub" style="width:100%">还没有历史记录，做题后会显示近 7 天趋势</div>'}</div>
    ${trend.length ? '<div class="card-sub" style="margin-top:6px">近 7 天做题量（柱高）与正确率（深浅）</div>' : ''}
  </div>
  <div class="stats-row"><div class="stat"><b>${rate}%</b><span>正确率</span></div><div class="stat"><b>${fmtTime(R.used)}</b><span>总用时</span></div><div class="stat"><b>${fmtTime(avgSec)}</b><span>每题均时</span></div></div>
  <div class="section-head"><h2 class="section-title">模块得分</h2></div>
  <div class="card">${mods.map((m) => {
    const h = hist.get(m.name);
    const histTxt = h && h.c ? ` · 历史 ${Math.round(((Number(h.ok) || 0) / Number(h.c)) * 100)}%` : '';
    const kps = [...m.kps.values()].sort((x, y) => y.total - x.total);
    const kpLine = kps.length > 1
      ? `<div class="kp-line">${kps.slice(0, 4).map((k) => `<span class="kp-tag${k.right === k.total ? ' ok' : k.right === 0 ? ' no' : ''}">${esc(k.name)} ${k.right}/${k.total}</span>`).join('')}${kps.length > 4 ? `<span class="kp-tag">+${kps.length - 4}</span>` : ''}</div>`
      : '';
    return `<div class="plan-stage"><div class="subject-main"><div class="subject-title">${esc(m.name)}</div><div class="subject-sub">答对 ${m.right} / ${m.total} · 用时 ${m.cost ? fmtTime(Math.round(m.cost / 1000)) : '—'}${histTxt}${m.total > m.answered ? ` · 未答 ${m.total - m.answered}` : ''}</div>${kpLine}</div><div class="weak-pct">${Math.round((m.right / m.total) * 100)}%</div></div>`;
  }).join('') || '<div class="empty-state">暂无数据</div>'}</div>
  <div class="section-head"><h2 class="section-title">复盘</h2><span class="section-more">${gList.length} 个模块</span></div>
  <div class="chips rv-filters">
    <button class="chip ${reviewFilter === 'all' ? 'active' : ''}" data-act="review-filter" data-f="all">全部 ${R.total}</button>
    <button class="chip ${reviewFilter === 'wrong' ? 'active' : ''}" data-act="review-filter" data-f="wrong">错题 ${wrongN}</button>
    <button class="chip ${reviewFilter === 'flag' ? 'active' : ''}" data-act="review-filter" data-f="flag">待定 ${fgSet.size}</button>
  </div>
  ${reviewHtml}
  ${wrongN > 0 ? `<button class="btn btn-primary btn-block" style="margin-top:14px" data-act="retry-wrong">错题再练</button>` : ''}`;
}

/* ---------- AI 刷题班 ---------- */
function renderPlan() {
  const p = S.plan;
  if (!p) {
    return `<div class="subpage-head"><button class="icon-btn" data-act="plan-back">‹</button><div class="subpage-title">AI 刷题班</div><span style="width:38px"></span></div>
    <div class="card-sub" style="margin:-6px 0 14px">按你的基础、目标分和备考时长，生成四阶段计划</div>
    <div class="filter-label">目标分</div><div class="chips">${[60, 70, 80].map((x) => `<button class="chip ${(S.profile.targetScore || 70) === x ? 'active' : ''}" data-plan-target="${x}">${x} 分</button>`).join('')}</div>
    <div class="filter-label">每天可投入</div><div class="chips">${[60, 90, 120].map((x) => `<button class="chip ${(S.profile.minutes || 90) === x ? 'active' : ''}" data-plan-min="${x}">${x} 分钟</button>`).join('')}</div>
    <div class="card" style="margin-top:14px"><div class="subject-title">当前数据</div><div class="subject-sub">累计做题 ${S.stats?.total || 0} · 正确率 ${S.stats?.rate || 0}% · ${examDateStatus()}</div></div>
    <button class="btn btn-primary btn-block" data-act="plan-gen">生成四阶段计划</button>`;
  }
  const due = dueIds().length;
  const weak = weakPoints();
  const today = todayCount();
  const remain = dailyRemaining();
  const done = due === 0 && remain === 0;
  return `<div class="subpage-head"><button class="icon-btn" data-act="plan-back">‹</button><div class="subpage-title">AI 刷题班</div><span style="width:38px"></span></div>
  <div class="card-sub" style="margin:-6px 0 10px">目标 ${p.target} 分 · 每天 ${p.minutes} 分钟 · ${examDateStatus()}</div>
  <div class="card"><div class="subject-title">AI 老师对你说</div><div class="ai-out">${esc(p.message)}</div></div>
  <div class="section-head"><h2 class="section-title">四阶段</h2></div>
  <div class="card">${p.stages.map((st, i) => `<div class="plan-stage"><div class="plan-no">${String(i + 1).padStart(2, '0')}</div><div class="subject-main"><div class="subject-title">${st.name} <span class="tag">${st.range}</span></div><div class="subject-sub">${st.desc} · ${st.focus}</div></div></div>`).join('')}</div>
  <div class="section-head"><h2 class="section-title">今日任务</h2></div>
  <div class="training-card"><div class="training-title">${done ? '今日任务完成' : due ? `待复习 ${due} 题` : `今日新题 ${Math.min(remain, 15)} 题`}</div><div class="training-sub">薄弱：${(weak[0] && weak[0].name) || '按模块轮换'} · 今日已做 ${today} / ${dailyGoal()}</div><button class="btn ${done ? 'btn-ghost' : 'btn-primary'} btn-block" data-act="${done ? 'extra-practice' : 'plan-practice'}">${done ? '再加练 10 题' : '开始今日任务'}</button></div>
  <button class="btn btn-ghost btn-block" data-act="plan-reset">重新生成计划</button>`;
}


/* ---------- AI 设置 ---------- */
const AI_GATEWAYS = [
  { label: 'DeepSeek', url: 'https://api.deepseek.com', model: 'deepseek-flash', agents: [1, 2], signup: 'https://platform.deepseek.com/api_keys', tip: '便宜、中文好，新号有免费额度' },
  { label: '智谱 BigModel', url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', agents: [4, 6], signup: 'https://open.bigmodel.cn/usercenter/apikeys', tip: 'glm-4-flash 免费额度大' },
  { label: '商汤 SenseNova', url: 'https://token.sensenova.cn/v1', model: 'SenseChat-5', agents: [], signup: 'https://platform.sensenova.cn', tip: '有免费额度' },
  { label: 'Open Code', url: 'https://opencode.ai/zen/v1', model: '', agents: [], signup: '', tip: '' },
];
async function openAi() {
  S.meView = 'ai'; S.tab = 'me';
  $('#view').innerHTML = '<div class="spinner"></div>';
  try {
    const [agents, skills] = await Promise.all([
      api('/api/ai/agents'),
      api('/api/skills').catch(() => []),
    ]);
    S.agents = agents || [];
    S.skills = skills || [];
  } catch (e) { toast(e.message); }
  if (S.tab === 'me' && S.meView === 'ai') go('me');
}
/* ---------- AI 助手（设置） ---------- */
function hostOf(url) {
  return String(url || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
}
function renderAiSettings() {
  const agents = S.agents || [];
  const skills = S.skills || [];
  const live = agents.filter((a) => a.enabled);
  const cur = live[0];
  const rows = agents.map((a) => `
    <div class="ai-row${a.enabled ? ' on' : ''}" data-act="ai-edit" data-id="${a.id}">
      <div class="ai-ava">${esc(String(a.name || 'AI').trim().slice(0, 1).toUpperCase())}</div>
      <div class="ai-row-main">
        <div class="ai-row-t">${esc(a.name || ('AI ' + a.id))}${a.enabled ? '<i class="ai-live"></i>' : ''}</div>
        <div class="ai-row-s">${esc(a.model || '还没选模型')} · ${esc(hostOf(a.base_url) || '还没填地址')}</div>
      </div>
      <button class="ai-sw${a.enabled ? ' on' : ''}" data-act="ai-toggle" data-id="${a.id}">${a.enabled ? '已启用' : '启用'}</button>
      <span class="ai-chev">›</span>
    </div>`).join('');
  const skillRows = skills.length
    ? skills.map((s) => `
      <div class="ai-skill">
        <div class="ai-skill-main">
          <div class="ai-skill-t">${esc(s.name)}</div>
          <div class="ai-skill-s">${s.inUse && s.inUse.length ? '被 ' + esc(s.inUse.join('、')) + ' 使用' : '还没挂到任何模型上'}${s.description ? ' · ' + esc(s.description) : ''}</div>
        </div>
        <button class="chip" data-act="ai-skill-del" data-name="${esc(s.name)}">移除</button>
      </div>`).join('')
    : '<div class="ai-empty">还没放技能包。技能包是给 AI 的参考资料，解析时会一起带过去。</div>';

  return `<div class="subpage-head"><button class="icon-btn" data-act="me-back">‹</button><div class="subpage-title">AI 助手</div><span style="width:38px"></span></div>

  <div class="ai-hero">
    <div class="ai-hero-k">${cur ? '正在用' : '当前状态'}</div>
    <div class="ai-hero-v">${cur ? esc(cur.model || '还没选模型') : '还没启用模型'}</div>
    <div class="ai-hero-s">${cur
      ? esc(cur.name || ('AI ' + cur.id)) + ' · ' + esc(hostOf(cur.base_url) || '还没填地址')
      : '填好地址和 Key 之后，讲题、批改、排计划才会真的跑起来'}</div>
    <div class="ai-hero-tags"><span class="tag">${agents.length} 个配置</span><span class="tag">${live.length} 个在用</span><span class="tag">${skills.length} 套技能</span></div>
  </div>

  ${agents.some(a=>a.api_key_masked) ? '' : '<button type="button" class="btn btn-ghost btn-block" data-act="ai-guide">查看 AI 配置步骤</button>'}
  <div class="sec-head"><h2>模型配置</h2><span class="sec-hint">Key 只存这台手机</span></div>
  <div class="card ai-list">${rows || '<div class="ai-empty">还没有配置。</div>'}</div>

  <div class="sec-head"><h2>解析缓存</h2></div>
  <div class="card">
    <div class="opt-row">
      <span class="opt-label">清空已缓存的解析<div class="opt-hint">同一道题重复问会直接用上次结果；清掉之后重新算</div></span>
      <button class="chip" data-act="ai-clear-cache">清空</button>
    </div>
  </div>

  <div class="sec-head"><h2>技能包</h2><span class="sec-hint">${skills.length} 套</span></div>
  <div class="card">${skillRows}
    <div class="opt-row">
      <span class="opt-label">内置技能默认开启<div class="opt-hint">申论批改、花生十三技巧；开着的话新装的机器进来自动挂上</div></span>
      <button class="switch ${S.settings.skills !== false ? 'on' : ''}" data-act="skills-toggle" aria-pressed="${S.settings.skills !== false}" aria-label="内置技能开关"></button>
    </div>
    <div class="btn-row"><button class="btn btn-ghost" data-act="ai-skill-builtin">装内置技能</button><button class="btn btn-ghost" data-act="ai-skill-import">从文本导入</button></div>
  </div>

  <p class="ai-foot">所有请求从这台手机直接发到你填的地址，不经过我们的服务器。</p>`;
}
function editAgent(id) {
  const a = (S.agents || []).find((x) => String(x.id) === String(id));
  if (!a) return;
  const presets = AI_GATEWAYS.map((g) => `<option value="${esc(g.url)}" ${a.base_url === g.url ? 'selected' : ''}>${esc(g.label)} · ${esc(g.url)}</option>`).join('');
  const skills = S.skills || [];
  sheet(`<div class="sheet-head"><b>${esc(a.name || '模型配置')}</b><button class="sheet-close">✕</button></div>
    <div class="ai-form">
      <div class="ai-form-sec">连接</div>
      <label class="ai-field"><span>常用地址</span><select class="field" id="ai-base-preset"><option value="">选一个网关，或自己填</option>${presets}<option value="__custom__">自定义…</option></select></label>
      <label class="ai-field"><span>Base URL</span><input class="field" id="ai-base" value="${esc(a.base_url || '')}" placeholder="https://api.deepseek.com/v1"></label>
      <label class="ai-field"><span>API Key</span><input class="field" id="ai-key" type="password" placeholder="${esc(a.api_key_masked || '还没填')}"><em>留空表示不改</em></label>
      <label class="ai-field"><span>模型</span><input class="field" id="ai-model" value="${esc(a.model || '')}" placeholder="deepseek-chat"></label>
      <button class="btn btn-ghost btn-block" data-act="ai-models" data-id="${a.id}">拉一下这个地址有哪些模型</button>
      <div class="ai-form-sec">生成参数</div>
      <div class="ai-two">
        <label class="ai-field"><span>温度</span><input class="field" id="ai-temp" type="number" step="0.1" min="0" max="1" value="${a.temperature ?? 0.5}"></label>
        <label class="ai-field"><span>最大输出长度（tokens）</span><input class="field" id="ai-maxtok" type="number" step="500" min="500" value="${a.max_tokens ?? 6000}"><span class="ai-hint">推理模型的思维链也算在里面，建议 6000 以上</span></label>
      </div>
      <label class="ai-field"><span>挂哪套技能</span><input class="field" id="ai-skill" list="ai-skill-list" value="${esc(a.skill || '')}" placeholder="不挂也行"><datalist id="ai-skill-list">${skills.map((s) => `<option value="${esc(s.name)}">`).join('')}</datalist></label>
      <div class="ai-form-sec">人设</div>
      <textarea class="field" id="ai-prompt" rows="7" placeholder="告诉它该怎么讲题">${esc(a.system_prompt || '')}</textarea>
    </div>
    <button class="btn btn-primary btn-block" data-act="ai-save" data-id="${a.id}">保存</button>
    <div class="btn-row"><button class="btn btn-ghost" data-act="ai-test" data-id="${a.id}">试一句</button><button class="btn btn-ghost" data-act="ai-history" data-id="${a.id}">历史版本</button></div>
    <div id="ai-extra" style="margin-top:10px"></div>`);
}

function agentFields() {
  const f = {
    base_url: ($('#ai-base')?.value || '').trim(),
    model: ($('#ai-model')?.value || '').trim(),
    skill: ($('#ai-skill')?.value || '').trim(),
    system_prompt: $('#ai-prompt')?.value || '',
    temperature: Number($('#ai-temp')?.value || 0.5),
    max_tokens: Number($('#ai-maxtok')?.value || 6000),
  };
  const key = ($('#ai-key')?.value || '').trim();
  if (key) f.api_key = key;
  return f;
}
async function saveAgentFields(id) {
  return api(`/api/ai/agents/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(agentFields()) });
}
async function fetchModelList(baseUrl, apiKey) {
  let base = String(baseUrl || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  const {aiUrl,urlMessage}=await import('../lib/endpoints.js');
  if (!aiUrl(base)) throw new Error(urlMessage);
  const nativeHttp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorHttp;
  const headers = { Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
  const doGet = async (url) => {
    if (nativeHttp) {
      const r = await nativeHttp.request({ url, method:'GET', disableRedirects:true, headers, connectTimeout: 15000, readTimeout: 30000 });
      return { ok: r.status >= 200 && r.status < 300, status: r.status, data: r.data };
    }
    const proxied = await api('/api/ai/models-proxy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ baseUrl: base, apiKey }) }).catch(() => null);
    if (proxied && !proxied.error) return { ok: true, status: 200, data: proxied };
    if (proxied && proxied.error) return { ok: false, status: proxied.status || 400, data: null, error: proxied.error };
    const r = await fetch(url, { headers,redirect:'error',credentials:'omit' });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => null) };
  };
  const cands = [`${base}/models`];
  if (!/\/v1$/.test(base)) cands.push(`${base}/v1/models`);
  let last = '';
  for (const url of cands) {
    const r = await doGet(url);
    if (r.ok && r.data) {
      const models = (Array.isArray(r.data.data) ? r.data.data : []).map((m) => (typeof m === 'string' ? m : m && m.id)).filter(Boolean);
      if (/open\.bigmodel\.cn/i.test(base)) {
        for (const m of ['GLM-4.1V-Thinking-Flash', 'GLM-4V-Plus', 'GLM-4V-Flash']) if (!models.includes(m)) models.push(m);
      }
      if (models.length) return models;
      last = '接口返回了空模型列表';
    } else {
      last = r.error || `HTTP ${r.status}`;
    }
  }
  throw new Error(last || '获取模型列表失败');
}
async function runAgentTest(id, box) {
  if (!box) return;
  box.innerHTML = '<div class="ai-loading"><span class="spinner ai-spinner"></span> 正在调用 AI…</div>';
  try {
    const r = await api(`/api/ai/agents/${id}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '（测试）请用一句话介绍你的职责，并说明你准备好了。' }) });
    box.innerHTML = r && r.content
      ? `<div class="ai-sec"><div class="ai-sec-title">调用成功</div><div class="ai-sec-body">${aiRichText(r.content)}</div></div>`
      : `<div class="empty-state" style="color:var(--red)">${esc(r?.error || r?.notice || '调用失败')}</div>`;
  } catch (e) {
    box.innerHTML = `<div class="empty-state" style="color:var(--red)">${esc(e.message)}</div>`;
  }
}
async function importBuiltinSkills(silent) {
  const bundles = ['skill-gongkao-huasheng13.json', 'skill-shenlun-master.json'];
  const imported = [];
  for (const f of bundles) {
    try {
      const r = await fetch('/app-assets/' + f, { cache: 'no-cache' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const b = await r.json();
      const paths = [...String(b.text || '').matchAll(/----- ([^\n]+) -----/g)].map((m) => ({ path: m[1], size: 0 }));
      const res = await api('/api/skills', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: b.name, description: '', text: b.text, files: [{ path: 'SKILL.md', size: 0 }, ...paths] }) });
      if (res.error) throw new Error(res.error);
      imported.push(b.name);
    } catch (e) { if (!silent) toast(`导入 ${f} 失败：${e.message}`); }
  }
  if (silent) return imported.length;
  if (imported.length) { toast('已导入：' + imported.join('、')); openAi(); }
}

/**
 * 首次启动（或用户重新打开开关）时把内置技能灌进技能库。
 * 技能内容就是 SKILL.md + references 全文，装在 IndexedDB 里，随用随取；
 * 没配 AI Key 也不影响，等配了模型就能直接挂上。
 */
const SKILLS_SEED_KEY = 'sg_skills_seeded';
async function ensureBuiltinSkills(force) {
  if (!force && S.settings.skills === false) return 0;
  if (!force && localStorage.getItem(SKILLS_SEED_KEY) === '1') return 0;
  const n = await importBuiltinSkills(true);
  if (n > 0) {
    try { localStorage.setItem(SKILLS_SEED_KEY, '1'); } catch { /* ignore */ }
    try { S.skills = await api('/api/skills'); } catch { /* ignore */ }
  }
  return n;
}
function openSkillImport() {
  sheet(`<div class="sheet-head"><b>导入技能</b><button class="sheet-close">✕</button></div><div class="filter-label">技能名</div><input class="field" id="sk-name" placeholder="如 my-skill"><div class="filter-label">说明（可选）</div><input class="field" id="sk-desc"><div class="filter-label">SKILL.md / 技能正文</div><textarea class="field" id="sk-text" rows="10" placeholder="粘贴 SKILL.md 内容"></textarea><button class="btn btn-primary btn-block" style="margin-top:12px" data-act="ai-skill-save">保存技能</button>`);
}


/* ---------- 数据与备份 ---------- */
/* ---------- 数据与备份 ---------- */
function renderDataPage() {
  setTimeout(async () => {
    const host = $('#bk-host');
    if (!host) return;
    const store = window.__LOCAL_STORE__;
    if (!store) {
      host.innerHTML = '<div class="empty-state">这一页只在 App 里能用。<br>网页版的数据存在服务器上。</div>';
      return;
    }
    let mod;
    try { mod = await import('../backup.js'); }
    catch (e) { host.innerHTML = `<div class="empty-state">备份模块没加载起来：${esc(e.message)}</div>`; return; }

    let d;
    try { d = await mod.collectData(store, { includeImages: true, includeKeys: false }); }
    catch (e) { host.innerHTML = `<div class="empty-state">读不到本地数据：${esc(e.message)}</div>`; return; }

    const wrongN = d.records.filter((r) => r.is_correct === 0).length;
    const imgN = mod.countImages(d.customQuestions);
    const autoOn = mod.autoBackupEnabled();
    const lastT = mod.lastAutoBackupTime();
    const canUndo = await mod.hasUndoSnapshot();
    const p2 = (n) => String(n).padStart(2, '0');
    const fmt = (ms) => {
      if (!ms) return '还没有';
      // 自动备份记录使用毫秒，导入文件使用带时区的 ISO 日期。
      const t = new Date(typeof ms === 'string' && !Number.isFinite(Number(ms)) ? ms : Number(ms));
      if (isNaN(t.getTime())) return '还没有';
      return `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())} ${p2(t.getHours())}:${p2(t.getMinutes())}`;
    };
    host.innerHTML = `
      <div class="data-hero">
        <div class="data-hero-k">这台手机上的数据</div>
        <div class="data-grid">
          <div class="data-m"><b>${d.records.length}</b><span>做题记录</span></div>
          <div class="data-m"><b>${wrongN}</b><span>错题</span></div>
          <div class="data-m"><b>${d.favorites.length + d.notes.length}</b><span>收藏与笔记</span></div>
        </div>
        <div class="data-hero-f">自定义题库 ${d.customBatches.length} 批 · ${d.customQuestions.length} 题${imgN ? ` · 图片 ${imgN} 张` : ''} · 技能 ${d.skills.length} 套</div>
      </div>

      <div class="btn-row data-main-btns">
        <button class="btn btn-primary" id="bk-export">导出备份</button>
        <button class="btn btn-ghost" id="bk-import">导入备份</button>
      </div>

      <div class="card">
        <button type="button" class="opt-row row-toggle" id="bk-auto" role="switch" aria-checked="${autoOn}" aria-label="每周自动备份" aria-describedby="bk-auto-hint">
          <span class="opt-label">每周自动备份<span class="opt-hint" id="bk-auto-hint">保存在应用内。卸载前请导出到其他位置。</span></span>
          <span class="switch${autoOn ? ' on' : ''}" aria-hidden="true"><i></i></span>
        </button>
        <div class="data-last">上次备份：${fmt(lastT)}</div>
        <div class="btn-row">
          <button class="btn btn-ghost" id="bk-now">现在就备份一次</button>
          <button class="btn btn-ghost" id="bk-history">历史备份</button>
        </div>
        ${canUndo ? '<button class="btn btn-ghost btn-block" id="bk-undo" style="margin-top:10px;color:var(--red)">撤销上次导入</button>' : ''}
        <p class="data-note">备份包含学习记录、批改、模考、个人计划、设置和自定义题库。自动备份与默认导出均不含 AI 密钥。</p>
      </div>`;

    // ---- 导出 ----
    const exportSheet = () => {
      sheet(`<div class="sheet-head"><b>导出备份</b><button class="sheet-close">✕</button></div>
        <div class="data-chk">
          <label><input type="checkbox" id="bk-opt-records" checked><span>作答 / 收藏 / 笔记 / 批改 / 模考历史与设置</span></label>
          <label><input type="checkbox" id="bk-opt-custom" checked><span>自定义题库（含图片）</span></label>
          <label><input type="checkbox" id="bk-opt-skills" checked><span>技能包</span></label>
          <label><input type="checkbox" id="bk-opt-keys"><span>迁移 AI 密钥（设置密码，加密整个文件）</span></label>
        </div>
        <button class="btn btn-primary btn-block" id="bk-export-go">生成文件</button>
        <p class="data-note">文件里有你的作答和笔记，只发给自己。</p>`);
      const go = $('#bk-export-go');
      if (!go) return;
      go.onclick = async () => {
        const rOn = $('#bk-opt-records').checked;
        const cOn = $('#bk-opt-custom').checked;
        const sOn = $('#bk-opt-skills').checked;
        const kOn = $('#bk-opt-keys').checked;
        if (!rOn && !cOn && !sOn) { toast('至少选一项'); return; }
        go.disabled = true; go.textContent = '正在打包…';
        try {
          const r = await mod.exportBackup(store, { includeKeys:kOn, includeRecords:rOn, includeCustom:cOn, includeSkills:sOn });
          toast(r.downloaded ? '开始下载' : '已生成 ' + r.filename);
          closeSheet();
        } catch (e) {
          toast('导出失败：' + e.message);
          go.disabled = false; go.textContent = '生成文件';
        }
      };
    };

    // ---- 导入预览 ----
    const openPreview = async (payload, filename) => {
      let plan;
      try { plan = await mod.planImport(store, payload.data, 'merge'); }
      catch (e) { toast('读不了这个文件：' + e.message); return; }
      const add = (o) => (o && o.add) || 0;
      const skip = (o) => (o && o.skip) || 0;
      sheet(`<div class="sheet-head"><b>导入预览</b><button class="sheet-close">✕</button></div>
        <div class="data-file">${esc(filename || '备份文件')}<em>${esc(fmt(payload.exportedAt))} · v${esc(payload.appVersion || '—')}</em></div>
        <div class="data-plan">
          <div><span>做题记录</span><b>+${add(plan.records)}</b>${skip(plan.records) ? `<em>已有 ${skip(plan.records)}</em>` : ''}</div>
          <div><span>批改记录</span><b>+${add(plan.essays)}</b></div>
          <div><span>收藏</span><b>+${add(plan.favorites)}</b>${skip(plan.favorites) ? `<em>已有 ${skip(plan.favorites)}</em>` : ''}</div>
          <div><span>笔记</span><b>+${add(plan.notes)}</b>${(plan.notes && plan.notes.update) ? `<em>更新 ${plan.notes.update}</em>` : ''}</div>
          <div><span>自定义题库</span><b>+${add(plan.batches)} 批 / +${add(plan.questions)} 题</b></div>
          <div><span>技能包</span><b>+${add(plan.skills)}</b></div>
        </div>
        <button class="btn btn-primary btn-block" id="bk-do-merge">合并进来</button>
        <button class="btn btn-ghost btn-block" id="bk-do-replace" style="margin-top:10px;color:var(--red)">覆盖所选分区</button>
        <p class="data-note">导入前会自动存一份当前数据的快照，导错了能撤销。</p>`);
      const run = async (btn, mode) => {
        if (mode === 'replace' && !confirm('将用备份中包含的分区替换本机对应数据，未导出的分区保留。确定继续？')) return;
        btn.disabled = true; btn.textContent = '正在导入…';
        try {
          const r = await mod.applyImport(store, payload, mode, { allowKeys:mod.confirmKeys(payload) });
          closeSheet();
          toast(`导入完成：记录 ${r.records} / 收藏 ${r.favorites} / 笔记 ${r.notes} / 自定义题 ${r.customQuestions}`);
          setTimeout(() => location.reload(), 1200);
        } catch (e) {
          toast('导入失败：' + e.message);
          btn.disabled = false; btn.textContent = mode === 'replace' ? '覆盖所选分区' : '合并进来';
        }
      };
      const a1 = $('#bk-do-merge'); if (a1) a1.onclick = () => run(a1, 'merge');
      const a2 = $('#bk-do-replace'); if (a2) a2.onclick = () => run(a2, 'replace');
    };

    // ---- 历史备份 ----
    const openHistory = async () => {
      let files = [];
      try { files = await mod.listAutoBackups(); } catch { files = []; }
      if (!files.length) { toast('还没有自动备份'); return; }
      sheet(`<div class="sheet-head"><b>历史备份</b><button class="sheet-close">✕</button></div>
        <div class="data-plan" id="bk-hist">${files.map((n) => `<div data-name="${esc(n)}"><span>${esc(n.replace(/^auto-/, '').replace(/\.json(\.gz)?$/, ''))}</span><b>${n.endsWith('.gz') ? '压缩' : '原始'}</b></div>`).join('')}</div>
        <p class="data-note">点一条就能恢复到那个时间点。</p>`);
      const list = $('#bk-hist');
      if (!list) return;
      list.querySelectorAll('[data-name]').forEach((row) => {
        row.style.cursor = 'pointer';
        row.onclick = async () => {
          try {
            const payload = await mod.readAutoBackup(row.dataset.name);
            closeSheet();
            await openPreview(payload, row.dataset.name);
          } catch (e) { toast('读不出来：' + e.message); }
        };
      });
    };

    const btnExport = $('#bk-export'); if (btnExport) btnExport.onclick = exportSheet;
    const btnImport = $('#bk-import');
    if (btnImport) btnImport.onclick = async () => {
      let file;
      try { file = await mod.pickBackupFile(); } catch { return; }
      if (!file) return;
      try {
        const payload = await mod.readBackupFile(file);
        await openPreview(payload, file.name);
      } catch (e) { toast(e.message); }
    };
    const sw = $('#bk-auto');
    if (sw) sw.onclick = () => {
      const on = sw.getAttribute('aria-checked')!=='true';
      mod.setAutoBackupEnabled(on);
      sw.setAttribute('aria-checked',String(on));
      sw.querySelector('.switch').classList.toggle('on',on);
      practiceHint(on ? '已开启每周自动备份' : '已关闭自动备份');
    };
    const btnNow = $('#bk-now');
    if (btnNow) btnNow.onclick = async () => {
      btnNow.disabled = true; btnNow.textContent = '正在备份…';
      try {
        const r = await mod.maybeAutoBackup(store, { force: true });
        toast(r ? '备份好了' : '当前环境不支持自动备份');
      } catch (e) { toast('备份失败：' + e.message); }
      btnNow.disabled = false; btnNow.textContent = '现在就备份一次';
    };
    const btnHist = $('#bk-history'); if (btnHist) btnHist.onclick = openHistory;
    const btnUndo = $('#bk-undo');
    if (btnUndo) btnUndo.onclick = async () => {
      if (!confirm('撤销上次导入，恢复到导入前的数据？')) return;
      try {
        await mod.undoLastImport(store);
        toast('已撤销');
        setTimeout(() => location.reload(), 900);
      } catch (e) { toast('撤销失败：' + e.message); }
    };
  }, 0);
  return `<div class="subpage-head"><button class="icon-btn" data-act="me-back">‹</button><div class="subpage-title">数据与备份</div><span style="width:38px"></span></div><div id="bk-host"><div class="spinner"></div></div>`;
}


/* ---------- 时政热点 ---------- */
let _politics = null;
let _politicsSrc = '';

// 首页先显示已随包或缓存保存的内容。只有显式刷新才等待网络，后台获取不阻塞离线阅读。
const POLITICS_URLS=[
 'https://raw.githubusercontent.com/CHAOYUE116/shangan/main/release/politics.json',
 'https://cdn.jsdelivr.net/gh/CHAOYUE116/shangan@main/release/politics.json',
];
let politicsReady=null, politicsNetwork=null, politicsStarted=false;
async function sourcePolitics(url,signal){
  const {validatePolitics}=await import('../lib/politics.js');
  const r=await fetch(url,{signal,cache:'no-store',credentials:'omit',redirect:'error'});
  if(!r.ok)throw Error('无法获取时政');
  if(Number(r.headers?.get?.('content-length'))>8*1024*1024)throw Error('时政文件过大');
  const sizeLimited=await r.text();
  if(sizeLimited.length>8*1024*1024)throw Error('时政文件过大');
  return validatePolitics(JSON.parse(sizeLimited));
}
async function refreshPolitics(){
  if(politicsNetwork)return politicsNetwork;
  const {mergePolitics}=await import('../lib/politics.js');
  if(politicsNetwork)return politicsNetwork;
  politicsNetwork=(async()=>{
    for(const url of POLITICS_URLS){
      const ac=new AbortController();
      const timer=setTimeout(()=>ac.abort(),5000);
      try{
        const remote=await sourcePolitics(url+'?t='+Date.now(),ac.signal);
        const combined=mergePolitics(_politics,remote);
        if(_politics && (Date.parse(remote.updatedAt)||0)<(Date.parse(_politics.updatedAt)||0) &&
            combined.items.length===_politics.items.length)continue;
        _politics=combined;
        _politicsSrc=combined.updatedAt===remote.updatedAt?'online':'cache';
        try{localStorage.setItem('sg_politics_cache',JSON.stringify(combined));}catch{/* 本轮仍可读 */}
        S.politicsCount=combined.items.length;
        const label=document.querySelector('#view [data-act="politics"] .quick-main i');
        if(S.tab==='home'&&label)label.textContent='共 '+S.politicsCount+' 篇';
        return combined;
      }catch{ /* 逐个尝试，旧内容保持可读 */ }
      finally{clearTimeout(timer);}
    }
    if(!_politics)throw Error('暂时无法获取时政，请稍后刷新');
    if(_politicsSrc==='online')_politicsSrc='cache';
    return _politics;
  })().finally(()=>{politicsNetwork=null;});
  return politicsNetwork;
}
async function loadPolitics(force=false) {
  if(_politics&&!force)return _politics;
  if(!_politics){
    if(!politicsReady)politicsReady=(async()=>{
      const {mergePolitics,validatePolitics}=await import('../lib/politics.js');
      let local,cache;
      try{local=await sourcePolitics('./app-assets/politics.json');}
      catch{try{local=await sourcePolitics('../app-assets/politics.json');}catch{/* 可用缓存 */}}
      try{cache=validatePolitics(JSON.parse(localStorage.getItem('sg_politics_cache')||'null'));}catch{/* 兼容无缓存或损坏 */}
      if(local||cache){
        _politics=mergePolitics(cache,local);
        _politicsSrc=local&&_politics.updatedAt===local.updatedAt?'local':'cache';
      }
    })().finally(()=>{politicsReady=null;});
    await politicsReady;
  }
  if(force||!_politics)return refreshPolitics();
  if(!politicsStarted){
    politicsStarted=true;
    refreshPolitics().catch(()=>{});
  }
  return _politics;
}

/** 把「时政汇总| xxx」这种前缀去掉，标题只留正文部分 */
function polTitle(t) {
  return String(t || '').replace(/^时政(汇总|热点)\s*[|｜]\s*/, '').trim();
}

/** 摘要里常把「时政热点 1 标题」连在一起，切掉前缀 */
function polSummary(s, title) {
  let t = String(s || "").replace(/\s+/g, " ").trim();
  // summary 字段里塞了「时政汇总| 标题 时政汇总| 标题 1 标题 …」这种重复，卡片摘要于是全是同一行。
  // 先把标记剥掉，再砍掉开头重复的那几遍标题，最后取第一句正文。
  t = t.replace(/时政(汇总|热点)\s*[|｜]?/g, " ").replace(/\s+/g, " ").trim();
  const ttl = String(title || "").trim();
  const escT = (x) => x.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  if (ttl) {
    // 只砍开头连续重复的标题（正文中间引用同一份文件名的要留着）
    const lead = new RegExp("^(?:\\s*" + escT(ttl) + "\\s*(?:\\d{1,2}(?=\\s))?\\s*)+");
    t = t.replace(lead, " ").replace(/\s+/g, " ").trim();
  } else {
    // 拿不到标题时，退一步：同一段《XX》在开头连出现两次以上，砍到最后一次之后
    const mt = t.match(/《[^》]{2,40}》/);
    if (mt && t.split(mt[0]).length > 2) t = t.split(mt[0]).join(" ").replace(/\s+/g, " ").trim();
  }
  // 标题字段与正文标题对不上时（标题是概括句、正文用《简称》），开头仍会连续重复，再兜一次
  const mt2 = t.match(/《[^》]{2,40}》/);
  if (mt2 && t.indexOf(mt2[0]) < 40 && t.split(mt2[0]).length > 2) {
    const last = t.lastIndexOf(mt2[0]);
    t = t.slice(last + mt2[0].length).replace(/^\s*\d{1,2}\s*/, "").replace(/\s+/g, " ").trim();
  }
  const segs = t.split(/(?<=[。！？])/).map((x) => x.replace(/^[\s|｜]+/, "").replace(/^\d{1,2}\s+(?=[《“"（])/, "").trim()).filter((x) => x.length >= 15);
  return (segs[0] || t).slice(0, 90);
}
async function openPolitics(force=false) {
  // 时政现在从首页快捷卡进，也可能从「我的」进——别硬把 tab 改成 me，
  // 否则返回时会莫名其妙落到「我的」页
  $('#view').innerHTML = '<div class="spinner"></div>';
  const head = '<div class="subpage-head"><button class="icon-btn" data-act="me-back">‹</button><div class="subpage-title">时政热点</div><button class="icon-btn" data-act="politics-refresh" aria-label="刷新">↻</button></div>';
  const spinner=$('#view').firstElementChild;
  try {
    const data = await loadPolitics(force);
    if(!spinner?.isConnected)return;
    const allItems = (data.items || []).slice().sort((a, b) => (a.date < b.date ? 1 : -1));
    S.politicsList = allItems;
    const readSet = polReadSet();
    const unreadOf = (x, idx) => !readSet.has(String(x.id != null ? x.id : idx));
    const unreadCount = allItems.filter((x, i) => unreadOf(x, i)).length;
    // 「只看未读」只在真的读过一些之后才有意义，否则等于全量列表
    const onlyUnread = !!S.polUnreadOnly && unreadCount > 0;
    const items = onlyUnread ? allItems.filter((x, i) => unreadOf(x, i)) : allItems;

    // 按月份分组，长列表才扫得动
    const groups = new Map();
    for (const it of items) {
      const d = String(it.date || '');
      const key = d.slice(0, 7) || '其他';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(it);
    }

    const monthLabel = (k) => {
      if (k === '其他') return '其他';
      const [y, m] = k.split('-');
      return `${y} 年 ${Number(m)} 月`;
    };

    const body = [...groups.entries()].map(([k, list]) => `
      <div class="pol-month">${esc(monthLabel(k))}<span>${list.length} 篇</span></div>
      <div class="pol-list">
      ${list.map((x, i) => {
        const idx = allItems.indexOf(x);
        const t = polTitle(x.title);
        const sum = polSummary(x.summary, t);
        const day = String(x.date || '').slice(8, 10) || '--';
        const pq = (x.practice || []).length;
        const isRead = !unreadOf(x, idx);
        return `<div class="pol-item ${isRead ? 'read' : ''}" data-act="politics-open" data-idx="${idx}">
          <div class="pol-card-r">
            <div class="pol-card-t">${esc(t)}${isRead ? '<span class="pol-read-tag">已读</span>' : ''}</div>
            ${sum ? `<div class="pol-card-s">${esc(sum)}</div>` : ''}
            <div class="pol-item-foot">
              <span class="pol-item-day">${esc(day)} 日 · ${Number(x.chars) || 0} 字</span>
              ${pq ? `<span class="pol-card-q">练一练 ${pq} 题</span>` : ''}
            </div>
          </div>
        </div>`;
      }).join('')}
      </div>
    `).join('');

    const srcTag = _politicsSrc === 'online' ? '已联网更新' : _politicsSrc === 'cache' ? '离线缓存' : '本地版本';
    const filterRow = `<div class="chips nowrap" style="margin:0 0 10px"><button class="chip ${onlyUnread ? '' : 'active'}" data-act="pol-filter" data-v="all">全部 ${allItems.length}</button>${unreadCount ? `<button class="chip ${onlyUnread ? 'active' : ''}" data-act="pol-filter" data-v="unread">未读 ${unreadCount}</button>` : ''}</div>`;
    $('#view').innerHTML = `${head}
      <div class="pol-top-note"><span>${items.length} 篇 · ${unreadCount ? `未读 ${unreadCount} 篇` : '都读过了'} · ${esc(srcTag)}</span><span>更新于 ${esc(String(data.updatedAt || '').slice(0, 10))}</span></div>
      ${filterRow}
      ${body || '<div class="empty-state">暂无时政数据</div>'}`;
  } catch (e) {
    if(!spinner?.isConnected)return;
    $('#view').innerHTML = `${head}<div class="empty-state">${esc(e.message)}</div>`;
  }
}

/* ---------- 时政已读 ---------- */
const POL_READ_KEY = 'sg_pol_read_v1';
function polReadSet() {
  try {
    const a = JSON.parse(localStorage.getItem(POL_READ_KEY) || '[]');
    return new Set(Array.isArray(a) ? a.map(String) : []);
  } catch { return new Set(); }
}
function polMarkRead(id) {
  if (id == null) return;
  try {
    const s = polReadSet();
    s.add(String(id));
    localStorage.setItem(POL_READ_KEY, JSON.stringify([...s].slice(-300)));
  } catch { /* ignore */ }
}

/** 时政文章末尾的「模拟演练」做成可点的题卡（2026-11 起采集脚本会把题目解析进 practice[]） */
function renderPolPractice(it, idx) {
  const qs = (it && it.practice) || [];
  if (!qs.length) return '';
  const saved = (S.polQuiz && S.polQuiz[it.id]) || {};
  const cards = qs.map((q, qi) => {
    const picked = saved[q.no != null ? q.no : qi];
    const ans = String(q.answer || '').trim();
    const opts = (q.options || []).map((t, oi) => {
      const key = String.fromCharCode(65 + oi);
      const cls = picked
        ? (key === ans ? ' pol-opt right' : (key === picked ? ' pol-opt wrong' : ' pol-opt locked'))
        : ' pol-opt';
      return `<button class="${cls.trim()}" data-act="pol-opt" data-idx="${idx}" data-o="${key}" data-q="${esc(q.no != null ? q.no : qi)}"${picked ? ' disabled' : ''}><i>${key}</i><span>${esc(t)}</span></button>`;
    }).join('');
    const fb = picked
      ? (String(picked) === ans ? '✓ 答对了' : '✗ 正确答案 ' + (ans || '—'))
      : '';
    return `<div class="pol-q" data-ans="${esc(ans)}">
      <div class="pol-q-stem"><b>${qi + 1}.</b> ${esc(q.stem || '')}</div>
      <div class="pol-opts">${opts}</div>
      <div class="pol-fb">${fb}</div>
    </div>`;
  }).join('');
  return `<div class="pol-practice">
    <div class="pol-practice-head">练一练<span>${qs.length} 题 · 点选项看答案</span></div>
    ${cards}
  </div>`;
}

function openPoliticsDetail(idx) {
  const it = (S.politicsList || [])[idx];
  if (!it) return;
  const raw = String(it.text || '')
    .replace(/^时政热点\s*\n?/, '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  // 正文是「1 / 标题 / 正文… / 2 / 标题 / 正文…」这种结构：编号单独成行、标题紧跟一行。
  // 按编号切成一个个主题，每个主题带序号，主题之间用分割线隔开。
  const para = (s) => (/^[一二三四五六七八九十]+是/.test(s)
    ? `<p class="pol-p"><b>${esc(s.slice(0, 3))}</b>${esc(s.slice(3))}</p>`
    : `<p class="pol-p">${esc(s)}</p>`);
  const secs = [];
  let cur = null;
  const loose = [];
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    const isNo = /^\d{1,2}$/.test(s);
    const isHead = isNo && raw[i + 1] && raw[i + 1].length <= 40 && !/^\d{1,2}$/.test(raw[i + 1]);
    if (isHead) {
      if (cur) secs.push(cur);
      cur = { no: s, title: raw[i + 1], body: [] };
      i++;
      continue;
    }
    if (cur) cur.body.push(s);
    else loose.push(s);
  }
  if (cur) secs.push(cur);

  const intro = loose.length ? `<div class="pol-sec-lead">${loose.map(para).join('')}</div>` : '';
  const body = secs.length
    ? intro + `<div class="pol-secs">${secs.map((x) => `<section class="pol-sec">
        <div class="pol-sec-h"><span class="pol-sec-no">${esc(x.no)}</span><h3 class="pol-h3">${esc(x.title)}</h3></div>
        ${x.body.map(para).join('')}
      </section>`).join('')}</div>`
    : intro || '<p class="pol-p">暂无正文</p>';

  sheet(`<div class="sheet-head"><b>${esc(polTitle(it.title))}</b><button class="sheet-close">✕</button></div>
    <div class="pol-detail-meta"><span>${esc(it.date || '')}</span><span>${secs.length ? secs.length + ' 个主题 · ' : ''}${Number(it.chars) || 0} 字</span></div>
    <div class="pol-body">${body}${renderPolPractice(it, idx)}</div>
    <button class="btn btn-ghost btn-block" style="margin-top:14px" data-act="close-sheet">关闭</button>`);
}

/* ---------- 外部链接 ---------- */
const EXTERNAL_LINKS = {
  feishu: 'https://my.feishu.cn/wiki/R0oTwIX7Ti014gkTTLtcIH60nwb',
};

/** 用系统浏览器打开外部链接（WebView 里 window.open 不可靠，优先走 Capacitor Browser） */
function openExternal(url) {
  if (!url) return;
  try {
    const B = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser;
    if (B && typeof B.open === 'function') { B.open({ url }); return; }
  } catch { /* 回退 */ }
  try {
    const a = document.createElement('a');
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    document.body.appendChild(a); a.click(); a.remove();
  } catch {
    location.href = url;
  }
}

/**
 * 在 App 内打开外部页面（原生 WebView，带登录态）。
 * 飞书知识库是私有的，未登录会 302 到 accounts.feishu.cn；iframe 因登录页 + 第三方 cookie 限制打不开，
 * 所以走原生 WebViewActivity：登录一次之后 cookie 留着，下次直接进页面。
 * 返回 false 表示当前环境没有原生桥（比如浏览器调试），调用方回退到 openExternal。
 */
function openInApp(url, title) {
  if (!url) return false;
  try {
    const N = window.NativeWebView;
    if (N && typeof N.open === 'function') { N.open(url, title || ''); return true; }
  } catch { /* 回退 */ }
  return false;
}

/* ---------- 题库在线更新 ---------- */
// 换成你自己的仓库地址；GitHub 直连不稳时用镜像
//
// 为什么有 7 个源：raw.githubusercontent 在国内时通时不通，gh-proxy 这类公共反代
// 偶尔 502/限速。原生层会并发跑「第一波」（反代 + raw 镜像 + 直连，12 秒封顶），
// 全挂了才跑「第二波」CDN —— 因为 jsDelivr 的 @main 有 12 小时缓存，
// 让它跟直连一起赛跑，它反而最快，拿到的却是半天前的清单（会误判"已是最新"）。
// 每个地址都带时间戳，避免任何一层拿到旧 manifest。
const MANIFEST_PATH = 'release/manifest.json';
// 版本号逐段比大小：0.5.37-20261113-1720 这种带日期的也能比
// （以前只判断「不同」，本地比清单新时会显示成 0.5.37 → 0.5.30 的「有更新」）
function verNewer(a, b) {
  const norm = (v) => String(v || '').split(/[^0-9]+/).filter(Boolean).map(Number);
  const x = norm(a); const y = norm(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] || 0; const q = y[i] || 0;
    if (p !== q) return p > q;
  }
  return false;
}
function manifestUrls(fresh) {
  const ts = fresh || Date.now();
  const raw = `raw.githubusercontent.com/CHAOYUE116/shangan/main/${MANIFEST_PATH}?t=${ts}`;
  return [
    `https://gh-proxy.com/https://${raw}`,
    `https://ghfast.top/https://${raw}`,
    `https://ghproxy.net/https://${raw}`,
    `https://raw.gitmirror.com/CHAOYUE116/shangan/main/${MANIFEST_PATH}?t=${ts}`,
    `https://${raw}`,
    `https://cdn.jsdelivr.net/gh/CHAOYUE116/shangan@main/${MANIFEST_PATH}?t=${ts}`,
    `https://fastly.jsdelivr.net/gh/CHAOYUE116/shangan@main/${MANIFEST_PATH}?t=${ts}`,
  ];
}
const UPDATE_MANIFEST_URLS = manifestUrls();

/**
 * 更新进度块。
 * 进度还是 0 的时候不画「0% 的空条」（看起来像没有进度条），改画一条流动条；
 * 一直不动超过 20 秒，补一行「网络慢，正在换源重试」。
 */
function updProgress(opts) {
  const o = opts || {};
  const p = Math.max(0, Math.min(100, Number(o.pct) || 0));
  const mb = (n) => (Number(n) > 0 ? (Number(n) / 1048576).toFixed(1) + ' MB' : '');
  const size = Number(o.total) > 0
    ? `${mb(o.got) || '0.0 MB'} / ${mb(o.total)}`
    : (mb(o.got) ? `已下载 ${mb(o.got)}（服务器没给总大小）` : (mb(o.total) || ''));
  const bar = p > 0
    ? `<div class="upd-prog-bar"><i style="width:${Math.max(3, p)}%"></i></div>`
    : '<div class="upd-prog-bar indet"><i></i></div>';
  const label = esc(o.label == null ? '正在下载' : String(o.label));
  const left = label + (p > 0 ? ' ' + p + '%' : '');
  return `<div class="upd-prog">${bar}
    ${(left || size) ? `<div class="upd-prog-meta"><span>${left}</span><span>${esc(size)}</span></div>` : ''}
    ${o.tip ? `<div class="upd-prog-tip">${esc(o.tip)}</div>` : ''}</div>`;
}

// 相册清单只在原生页显示，网页不能提交待删除的文件。
function openMediaAudit() {
  try {
    if(typeof window.NativeMedia?.review==='function'){window.NativeMedia.review();return;}
  } catch { /* 旧壳或系统不支持 */ }
  toast('当前版本无法安全核对，请在系统相册中手动查看');
}

function checkUpdate(mode) {
  if (!window.AppUpdate) { toast('在线更新只在 App 内可用'); return; }
  // 题库和 App 是两条独立的更新链：各查各的，各说各的。
  // 之前 App 弹层第一行显示的是题库的 message（「已是最新题库 0.5.x」），
  // 用户扫一眼就以为没检测到新版 App —— 现在彻底分开。
  const onlyApp = mode === 'app';
  const mb = (n) => { const v = Number(n) || 0; return v > 0 ? (v / 1048576).toFixed(1) + ' MB' : '大小未知'; };
  sheet(`<div class="sheet-head"><b>${onlyApp ? 'App 更新' : '题库更新'}</b><button class="sheet-close">✕</button></div>
    <div id="upd-body" style="padding:4px 0 16px"><div class="card-sub">${onlyApp ? '正在检查 App 新版本…' : '正在检查题库更新…'}</div>
    ${updProgress({ pct: 0, label: '' })}</div>`);
  // 后台已经在下载时不要再 reset：reset 会把进度清零，弹层看起来「没在下载」，
  // 而通知栏那条进度还在正常走 —— 用户会以为进度条丢了
  let pre = {};
  try { pre = JSON.parse(window.AppUpdate.status()); } catch { /* ignore */ }
  const beginCheck = () => {
    const urls = JSON.stringify(manifestUrls());
    if (onlyApp && window.AppUpdate.checkApp) window.AppUpdate.checkApp(urls, false);
    else window.AppUpdate.start(urls);
  };
  if (!pre.running && pre.newAppState !== 'downloading' && !(onlyApp && pre.newAppState === 'done')) {
    window.AppUpdate.reset();
    beginCheck();
  }

  const t0 = Date.now();
  let reloading = false;
  let autoRetried = false;
  let lastState = '';
  // 进度停滞检测：百分比 20 秒没变过，就提示「网络慢」，免得用户盯着一条不动的条
  let seenPct = -1;
  let seenAppPct = -1;
  let movedAt = Date.now();
  let appMovedAt = Date.now();
  clearInterval(checkUpdate._t);
  checkUpdate._t = setInterval(() => {
    let s;
    try { s = JSON.parse(window.AppUpdate.status()); } catch { return; }
    const box = $('#upd-body');
    if (!box) { clearInterval(checkUpdate._t); return; }
    const pct = Number(s.progress) || 0;
    const appPctNow = Number(s.newAppProgress) || 0;
    const now = Date.now();
    if (pct !== seenPct) { seenPct = pct; movedAt = now; }
    if (appPctNow !== seenAppPct) { seenAppPct = appPctNow; appMovedAt = now; }
    const dlingStalled = s.state === 'downloading' && now - movedAt > 20000;
    const appStalled = s.newAppState === 'downloading' && now - appMovedAt > 20000;
    const canApply = s.state === 'done' && s.hasPending;
    const finished = s.state === 'done' && !s.hasPending;
    const stuck = s.state === 'checking' && Date.now() - t0 > 45000;
    const curVer = s.currentVersionName || APP_VERSION;
    // 从 checking 掉进 error：多半是某次 DNS/反代抽风，自动再试一次（换新时间戳）
    if (s.state === 'error' && lastState === 'checking' && !autoRetried && !s.hasPending) {
      autoRetried = true;
      setTimeout(() => { try { if ($('#upd-body')) beginCheck(); } catch { /* ignore */ } }, 1200);
    }
    lastState = s.state;

    let body;

    if (onlyApp) {
      const appPct = Number(s.newAppProgress) || 0;
      const dl = Number(s.newAppDownloaded) || 0;
      const tt = Number(s.newAppTotal) || Number(s.newAppSize) || 0;
      const appErr = s.newAppState === 'error';
      const dling = s.newAppState === 'downloading';
      const done = s.newAppState === 'done';

      let head, sub;
      if (stuck) {
        head = '没查到更新源';
        sub = '网络不通或更新源被挡，点下面重新检查';
      } else if (s.newAppAvailable) {
        head = `v${esc(curVer)} → <b style="color:var(--primary,#3D6FE0)">v${esc(s.newAppVersion)}</b>`;
        sub = `新版本 ${mb(s.newAppSize)}`;
      } else if (s.state === 'error') {
        head = '检查失败';
        sub = esc(s.message || '更新源不可达');
      } else if (s.state === 'checking') {
        head = '正在检查…';
        sub = `当前 v${esc(curVer)}，读更新清单中`;
      } else {
        head = `已是最新版 v${esc(curVer)}`;
        sub = '更新清单里没有更高的版本号';
      }

      body = `
        <div style="font-size:20px;font-weight:600;line-height:1.35;margin:2px 0 6px">${head}</div>
        <div class="card-sub" style="margin:0 0 12px">${sub}</div>
        ${(dling || appStalled) ? updProgress({
          pct: appPct, got: dl, total: tt, label: appPct > 0 ? '正在下载' : '',
          tip: appStalled
            ? '网络慢，正在换源重试…（可以留在这一页，也可以退出去让它后台下）'
            : (s.notifOk === false ? '状态栏看不到进度条：系统的「通知」权限没给。去 设置 → 应用 → 上岸 → 通知 打开即可' : ''),
        }) : ''}
        ${done ? '<div class="card-sub" style="margin:0 0 10px;color:var(--green,#1a7f37)">下载完成。点下面按钮安装（安装时 App 会关闭）</div>' : ''}
        ${s.newAppState === 'needPermission' ? '<div class="card-sub" style="margin:0 0 10px;color:var(--orange,#b26a00)">要先允许「安装未知应用」。已帮你打开系统设置，打开开关后回来点安装。</div>' : ''}
        ${appErr && s.newAppAvailable ? `<div class="card-sub" style="margin:0 0 10px;color:var(--red,#c62828)">${esc(s.message || '下载失败')}</div>` : ''}
        ${(done || s.newAppState === 'needPermission') && s.newAppAvailable
          ? `<button class="btn btn-primary btn-block" id="upd-install">立即安装</button>
             <button class="btn btn-ghost btn-block" style="margin-top:10px" id="upd-app">重新下载</button>`
          : (s.newAppAvailable ? `<button class="btn btn-primary btn-block" id="upd-app"${dling ? ' disabled' : ''}>${dling ? (appPct > 0 ? `下载中 ${appPct}%` : '下载中…') : (appErr ? '重试下载' : '下载并安装')}</button>` : '')}
        ${(stuck || s.state === 'error') ? '<button class="btn btn-ghost btn-block" style="margin-top:12px" id="upd-retry">重新检查</button>' : ''}`;
    } else {
      const tikuNewer = verNewer(s.remoteVersion, s.localVersion);
      const ver = tikuNewer
        ? `${esc(s.localVersion || '无记录')} → ${esc(s.remoteVersion)}`
        : `${esc(s.localVersion || s.remoteVersion || '无记录')}${s.state === 'uptodate' ? '（已是最新）' : ''}`;
      // 用缓存时原生已经把说明拼进 message 了，这里去掉，避免和下面的诊断行重复
      let line = esc(String(s.message || '处理中…').replace(/（网络不稳，用的是本机 \d+ 分钟前的清单）$/, ''));
      // 原生那句是按「只要不同就算更新」写的，本地比清单新时会自相矛盾，这里统一改口径
      if (!tikuNewer && s.state === 'uptodate') line = '题库已是最新，不需要更新';
      // 下载中原生那条 message 自己带着百分比和大小，和下面进度条重复，换成一句人话
      if (s.state === 'downloading') line = '题库有更新，正在下载增量包';
      if (stuck) line = '检查超时 —— 换个网络或点下面重试';
      body = `
        <div class="card-sub">${line}</div>
        ${(s.state === 'checking' || s.state === 'downloading' || canApply) ? updProgress({
          pct, got: s.downloaded, total: s.total,
          label: pct > 0 ? (s.state === 'done' ? '已下载' : '正在下载') : '',
          tip: dlingStalled ? '网络慢，还在下，可以留着这一页等它；超过 3 分钟没动静再点重试' : '',
        }) : ''}
        <div class="card-sub" style="margin-top:8px">题库版本：${ver}</div>
        ${canApply ? '<button class="btn btn-primary btn-block" style="margin-top:14px" id="upd-apply">立即更新（' + esc(s.remoteVersion) + '）</button>' : ''}
        ${s.state === 'error' || stuck ? '<button class="btn btn-ghost btn-block" style="margin-top:12px" id="upd-retry">重试</button>' : ''}`;
    }

    // 诊断行：告诉用户这次清单是从哪个源拿的；如果用了本机缓存，说明网络没通
    const srcNote = s.cachedManifest
      ? `网络没连上更新源，用的是本机缓存清单（${Number(s.cacheAgeMin) || 0} 分钟前）`
      : (s.manifestSource
        ? `清单来源：${esc(s.manifestSource)}${String(s.manifestSource).includes('jsDelivr') ? '（CDN 有缓存，版本号可能滞后几小时）' : ''}`
        : '');
    if (srcNote && !finished) {
      body += `<div class="card-sub" style="margin-top:10px;font-size:12px;opacity:.72">${srcNote}</div>`;
    }

    box.innerHTML = body;

    const ai = $('#upd-install');
    if (ai) ai.onclick = () => {
      try {
        const r = window.AppUpdate.installApp();
        if (r === 'ok') { toast('已打开安装器'); closeSheet(); }
        else if (r === 'needPermission') toast('请在系统设置里允许「安装未知应用」');
        else toast(String(r || '安装失败'));
      } catch (e) { toast('安装失败：' + e.message); }
    };
    const ab = $('#upd-app');
    if (ab) ab.onclick = () => {
      if (s.newAppState === 'downloading') return;
      try {
        window.AppUpdate.downloadApp();
        toast('正在下载新版 App…');
        // 原生把状态切成 downloading 有几百毫秒延迟，这期间轮询可能已经把定时器停掉，
        // 结果弹层一直停在「下载并安装」按钮上（就是「点了没进度条」那种）。先乐观渲染一屏。
        box.innerHTML = updProgress({ pct: 0, label: '正在准备下载…' })
          + '<div class="card-sub" style="margin-top:8px">已经开始下载，进度一两秒后出来</div>';
      } catch (e) { toast('下载失败：' + e.message); }
    };
    const ap = $('#upd-apply');
    if (ap) ap.onclick = () => {
      const r = window.AppUpdate.applyPending();
      if (r === 'applying') {
        ap.disabled = true;
        box.innerHTML = '<div class="card-sub">正在校验新题库，完成后自动重新加载…</div>';
      } else if (r === 'ok' || (typeof r === 'string' && r.startsWith('ok'))) {
        box.innerHTML = '<div class="card-sub">题库已更新，正在重新加载…</div>';
      } else { toast(r); }
    };
    const rt = $('#upd-retry');
    if (rt) rt.onclick = () => { closeSheet(); checkUpdate(mode); };

    // 题库更新落地后自动重载一次（App 更新走系统安装器，不重载）
    if (finished && !onlyApp && !reloading) {
      reloading = true;
      clearInterval(checkUpdate._t);
      setTimeout(() => { try { location.reload(); } catch { /* ignore */ } }, 1200);
    }
    // 注意：只查 App 时 s.state 是「题库」那条线的状态，一般是 uptodate/error，
    // 以前这里不分模式就停表 —— 点完下载的那一瞬间 newAppState 还没变成 downloading，
    // 定时器被误杀，弹层永远停在「下载并安装」，进度条再也不出现。
    if (!onlyApp && ['error', 'uptodate'].includes(s.state)
        && !['downloading'].includes(s.newAppState)) clearInterval(checkUpdate._t);
    // 下载完成后轮询没意义了，App 更新这一支可以停（题库那支还要继续）
    if (onlyApp && ['done', 'needPermission', 'error'].includes(s.newAppState)) clearInterval(checkUpdate._t);
  }, 600);
}

/* ---------- 学习统计 ---------- */
// 接口只回有记录的天；图表要固定 7 列，缺的补 0，否则「近 7 天」里只剩两列，看不出趋势
function fillLast7(got) {
  const map = new Map((got || []).filter((x) => x && x.d).map((x) => [String(x.d), x]));
  const out = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out.push(map.get(k) || { d: k, c: 0, ok: 0 });
  }
  return out;
}

/* ---------- 能力分析（照粉笔用户报告的思路做本地版） ---------- */
// 目标正确率：粉笔按模块给不同目标，这里用同一套口径（可后续按省份调）
const MOD_TARGET = {
  '政治理论': 75, '常识判断': 80, '言语理解与表达': 70, '数量关系': 68,
  '判断推理': 80, '资料分析': 87, '公基·政治理论': 75, '法律常识': 75,
  '综合常识': 70, '经济常识': 70, '科技常识': 70, '人文常识': 70,
  '地理国情': 70, '公文写作': 75,
};
const MOD_ORDER = ['政治理论', '常识判断', '言语理解与表达', '数量关系', '判断推理', '资料分析',
  '公基·政治理论', '法律常识', '经济常识', '科技常识', '人文常识', '地理国情', '综合常识', '公文写作'];

function modPct(x) { return x && x.c ? Math.round((x.ok / x.c) * 100) : 0; }
const MOD_SHORT = {
  '政治理论': '政治', '常识判断': '常识', '言语理解与表达': '言语', '数量关系': '数量',
  '判断推理': '判断', '资料分析': '资料', '公基·政治理论': '政治', '法律常识': '法律',
  '经济常识': '经济', '科技常识': '科技', '人文常识': '人文', '地理国情': '地理',
  '综合常识': '综合', '公文写作': '公文',
};
const modLabel = (ch) => MOD_SHORT[ch] || String(ch).replace(/^公基·/, '').slice(0, 4);

/** 六个模块的雷达图：我的（实心）vs 目标（虚线框） */
function radarSvg(mods) {
  const CX = 130, CY = 118, R = 72;
  const n = mods.length || 6;
  const pt = (i, pct) => {
    const a = (-90 + (360 / n) * i) * Math.PI / 180;
    const r = R * Math.max(0.04, Math.min(1, pct / 100));
    return [CX + Math.cos(a) * r, CY + Math.sin(a) * r];
  };
  const ring = (scale) => {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (-90 + (360 / n) * i) * Math.PI / 180;
      pts.push(`${(CX + Math.cos(a) * R * scale).toFixed(1)},${(CY + Math.sin(a) * R * scale).toFixed(1)}`);
    }
    return pts.join(' ');
  };
  const poly = (key) => mods.map((m, i) => pt(i, key === 'me' ? modPct(m) : (m.target || 70)).map((v) => v.toFixed(1)).join(',')).join(' ');
  const labels = mods.map((m, i) => {
    const a = (-90 + (360 / n) * i) * Math.PI / 180;
    const x = CX + Math.cos(a) * (R + 26);
    const y = CY + Math.sin(a) * (R + 20);
    const anchor = Math.abs(Math.cos(a)) < 0.3 ? 'middle' : Math.cos(a) > 0 ? 'start' : 'end';
    const zero = !(Number(m.c) > 0);
    const col = zero ? '#B9BFC9' : '#7A8194';
    const label = zero ? `${modLabel(m.chapter)}·未做` : modLabel(m.chapter);
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" class="rp-lb${zero ? ' zero' : ''}" fill="${col}" font-size="11" font-weight="500" style="fill:${col};font-size:11px;font-weight:500">${esc(label)}</text>`;
  }).join('');
  return `<svg class="rp-radar" viewBox="0 0 260 240" role="img" aria-label="模块能力雷达">
    ${[1, 0.75, 0.5, 0.25].map((k) => `<polygon points="${ring(k)}" class="rp-grid${k === 1 ? ' outer' : ''}" />`).join('')}
    ${mods.map((_, i) => { const [x, y] = pt(i, 100); return `<line x1="${CX}" y1="${CY}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" class="rp-spoke" />`; }).join('')}
    <polygon points="${poly('target')}" class="rp-target" />
    <polygon points="${poly('me')}" class="rp-me" />
    ${labels}
  </svg>`;
}

/** 预测分：按模块正确率折算（有引擎时优先用引擎概率，见 lab） */
function estimateScore(byChapter) {
  const mods = (byChapter || []).filter((x) => x.c > 0);
  if (!mods.length) return 0;
  let wsum = 0, sum = 0;
  for (const m of mods) {
    const w = Math.min(1, m.c / 20);            // 样本越多权重越大，最多 1
    wsum += w; sum += w * (m.ok / m.c);
  }
  if (!wsum) return 0;
  const rate = sum / wsum;
  // 正确率 → 百分制（线性，与粉笔「26.7% 正确率 ≈ 27 分」的观感一致；只是折算，不是预测）
  return Math.max(0, Math.min(100, Math.round(rate * 100)));
}

function ringSvg(score) {
  const R = 46, C = 2 * Math.PI * R;
  const on = Math.max(0, Math.min(100, score)) / 100 * C;
  return `<svg class="rp-ring" viewBox="0 0 120 120" role="img" aria-label="估分 ${score}">
    <circle cx="60" cy="60" r="${R}" class="rp-track" />
    <circle cx="60" cy="60" r="${R}" class="rp-val" stroke-dasharray="${on.toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)" />
    <text x="60" y="62" text-anchor="middle" class="rp-num">${score}</text>
    <text x="60" y="82" text-anchor="middle" class="rp-sub">估分 / 100</text>
  </svg>`;
}

// ---------- AI 学情分析 ----------
// 只把聚合数字发给 AI（题目正文一条都不发），结果在本次会话里缓存，方便反复看。
const AI_REV_KEY = 'sg_ai_review_v1';

function examSubjectForAi() {
  const p = S.profile || {};
  if (S.practice && S.practice.subject) return S.practice.subject;
  return p.examType === '公务员' ? '公务员·行测' : '事业编·职测';
}

async function runAiReview(force) {
  const days = S.statsDays || 21;
  if (S.aiRev && S.aiRev.data && !force) return; // 已有结果就不重复烧 token
  S.aiRev = { loading: true };
  go('me');
  try {
    const agents = await api('/api/ai/agents');
    const hasKey = (agents || []).some((x) => x.api_key_masked || x.api_key);
    if (!hasKey) {
      S.aiRev = { err: '还没填 AI Key。到「我的 → AI 设置」填一个，就能让 AI 读你的数据。', needKey: true };
      go('me');
      return;
    }
    const p = await api(`/api/records/study-payload?days=${days}`);
    if (!p || !p.overall || !p.overall.做) {
      S.aiRev = { err: '还没有做题记录，先做 20 道再来看分析。' };
      go('me');
      return;
    }
    const interval = profiles.examDays(S.profile.examDate);
    const dLeft = interval != null && interval >= 0 ? interval : null;
    const payload = {
      meta: { 距考试天数: dLeft, 目标分: Number(S.profile && S.profile.targetScore) || 70, 科目: examSubjectForAi(), 每日目标题量: Number(S.profile && S.profile.dailyGoal) || 20 },
      ...p,
    };
    const res = await api('/api/ai/study-review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload }) });
    if (!res || !res.data) {
      S.aiRev = { err: (res && res.notice) || '分析失败，请重试' };
      go('me');
      return;
    }
    S.aiRev = { data: res.data, at: Date.now(), days };
    try { localStorage.setItem(AI_REV_KEY, JSON.stringify(S.aiRev)); } catch { /* 存不下就算了 */ }
    go('me');
  } catch (e) {
    S.aiRev = { err: String(e.message || e) };
    go('me');
  }
}

async function runAiDrill(target, n, diff) {
  if (!target) return;
  try {
    if (target === '错题') {
      const r = await api('/api/records/wrong?limit=50');
      const wrong=((r && r.list) || []).filter(x=>x.available!==false);
      const ids = wrong.map((x) => x.questionId);
      if (!ids.length) { toast('错题本是空的'); return; }
      const qs = await fetchQuestions(ids.slice(0, Math.max(5,n)),wrong.map(x=>x.paperId));
      if (qs.length) startPractice(qs, 'AI 建议 · 错题重做', qs[0].subject || examSubjectForAi(), 'wrong');
      else toast('错题加载失败');
      return;
    }
    const subj = examSubjectForAi();
    const url = `/api/practice?subject=${encodeURIComponent(subj)}&chapter=${encodeURIComponent(target)}&n=${Math.max(5, n)}&difficulty=${encodeURIComponent(diff)}&year=10`;
    const qs = await api(url);
    const list = Array.isArray(qs) ? qs : (qs && qs.qs) || [];
    if (!list.length) { toast(`「${target}」暂时没有这档题`); return; }
    startPractice(list, `AI 建议 · ${target}`, list[0].subject || subj, 'custom-ai');
  } catch (e) {
    toast(String(e.message || e));
  }
}

const AI_REV_DISC = '<div class="ai-rev-disc">AI 分析仅供参考：结论由模型根据你的做题统计生成，可能有误，也不构成备考建议；以真题、官方考纲和你自己的判断为准。</div>';

function aiReviewBlock() {
  if (!S.aiRev) {
    try { const c = JSON.parse(localStorage.getItem(AI_REV_KEY) || 'null'); if (c && c.data) S.aiRev = c; } catch { /* 忽略 */ }
  }
  const r = S.aiRev || {};
  const head = '<div class="section-head"><h2 class="section-title">AI 学情分析</h2><span class="muted">只喂数字，不传题目</span></div>';
  if (r.loading) {
    return `${head}<div class="card"><div class="ai-loading"><span class="spinner ai-spinner"></span><span>正在读你的数据，十几秒…</span></div>${AI_REV_DISC}</div>`;
  }
  if (!r.data) {
    const msg = r.err || '让 AI 读一遍你的做题数据，给一份「先补哪、怎么练」的方案。';
    return `${head}<div class="card"><div class="rp-mod"><div class="subject-main"><div class="subject-title">还没分析</div><div class="subject-sub">${esc(msg)}</div></div>
      <button class="btn btn-primary btn-sm" data-act="${r.needKey ? 'ai' : 'ai-review'}">${r.needKey ? '去填 Key' : '分析一下'}</button></div>${AI_REV_DISC}</div>`;
  }
  const d = r.data;
  const scores = (d.scores || []).map((s) => `<div class="ai-rev-score"><span>${esc(s.维度)}</span><div class="ai-rev-bar"><i style="width:${Math.max(2, Math.min(100, s.分))}%"></i></div><b>${s.分}</b><em>${esc(s.说明 || '')}</em></div>`).join('');
  const diag = (d.diagnosis || []).map((x) => `<div class="ai-rev-diag"><div class="ai-rev-diag-h"><b>${esc(x.标题)}</b><span class="ai-rev-imp i${x.影响 === '高' ? 'h' : x.影响 === '中' ? 'm' : 'l'}">影响${esc(x.影响 || '中')}</span></div><p>${esc(x.依据)}</p></div>`).join('');
  const causes = (d.root_causes || []).map((c) => `<div class="ai-rev-cause"><b>${esc(c.现象)}</b><p>原因：${esc(c.原因)}</p>${c.误区 ? `<p class="muted">常见误区：${esc(c.误区)}</p>` : ''}</div>`).join('');
  const daily = ((d.plan && d.plan.每日) || []).map((x, i) => `<li><b>${i + 1}. ${esc(x.动作)}</b><span>${esc(x.时长)}</span><em>${esc(x.说明)}</em></li>`).join('');
  const drills = (d.drills || []).map((x) => `<div class="ai-rev-drill"><div><b>${esc(x.名称)}</b><em>${esc(x.为什么)}</em></div>
    <button class="btn btn-primary btn-sm" data-act="ai-drill" data-target="${esc(x.目标)}" data-n="${x.题量}" data-diff="${esc(x.难度)}">去练 ${x.题量} 题</button></div>`).join('');
  const risks = (d.risks || []).map((x) => `<li>${esc(x)}</li>`).join('');
  return `${head}<div class="card rp-card">
    <div class="ai-rev-sum">${esc(d.summary)}</div>
    <div class="ai-rev-sub">基于 ${r.days || 21} 天数据 · 置信度 ${esc(d.confidence || '中')}</div>
    ${scores ? `<div class="ai-rev-sec">六维评分</div>${scores}` : ''}
    ${diag ? `<div class="ai-rev-sec">诊断</div>${diag}` : ''}
    ${causes ? `<div class="ai-rev-sec">根因</div>${causes}` : ''}
    ${daily ? `<div class="ai-rev-sec">这周怎么练</div>${d.plan.本周目标 ? `<div class="ai-rev-goal">${esc(d.plan.本周目标)}</div>` : ''}<ol class="ai-rev-list">${daily}</ol>${d.plan.里程碑 ? `<div class="ai-rev-sub">验收：${esc(d.plan.里程碑)}</div>` : ''}` : ''}
    ${drills ? `<div class="ai-rev-sec">给你配好的训练</div>${drills}` : ''}
    ${risks ? `<div class="ai-rev-sec">要注意</div><ul class="ai-rev-list">${risks}</ul>` : ''}
    ${d.next_check ? `<div class="ai-rev-foot"><span>${esc(d.next_check)}</span><button class="link-sm" data-act="ai-review" data-force="1">重新分析</button></div>` : ''}
    ${AI_REV_DISC}
  </div>`;
}

function renderStatsPage() {  const st = S.stats || {};
  const by = (st.byChapter || []).slice().sort((a, b) => (a.c ? a.ok / a.c : 0) - (b.c ? b.ok / b.c : 0));
  const filled = fillLast7(st.last7);
  const pct = (x) => (x.c ? Math.round((x.ok / x.c) * 100) : 0);
  const days = S.statsDays || 0;
  const scopeName = days ? `近 ${days} 天` : '全部';

  // 雷达固定轴 + 融合口径：首次测评先验（6 题/模块）+ 之后的做题记录，画像是同一个账本
  const blend = blendModules();
  const picked = blend.map((m) => ({ chapter: m.chapter, c: m.nEff, ok: Math.round(m.rate * m.nEff), target: m.target }));
  const radarMods = picked;
  const score = abilityScore();
  const showRadar = picked.some((x) => x.c > 0);
  const blendedWeak = blend.filter((m) => m.nEff >= 5).slice().sort((a2, b2) => a2.rate - b2.rate)[0] || null;

  return `<div class="subpage-head"><button class="icon-btn" data-act="me-back">‹</button><div class="subpage-title">学习统计</div><span style="width:38px"></span></div>
  <div class="segmented seg-sm rp-scope">${[7, 30, 0].map((d) => `<button class="${days === d ? 'active' : ''}" data-act="stats-scope" data-days="${d}">${d ? `近 ${d} 天` : '全部'}</button>`).join('')}</div>
  <div class="stats-row"><div class="stat"><b>${st.total || 0}</b><span>做题（${scopeName}）</span></div><div class="stat"><b>${st.rate || 0}%</b><span>正确率</span></div><div class="stat"><b>${st.wrong || 0}</b><span>答错</span></div></div>

  <div class="section-head"><h2 class="section-title">能力分析</h2><span class="muted">${showRadar ? '我的 vs 目标' : ''}</span></div>
  <div class="card rp-card">
    <div class="rp-top">
      ${ringSvg(score)}
      <div class="rp-top-txt">
        <div class="rp-top-t">按模块正确率折算的估分</div>
        <div class="rp-top-s">${blendedWeak ? `最该补：${esc(blendedWeak.chapter)} ${Math.round(blendedWeak.rate * 100)}%（${blendedWeak.c} 题）` : '做完几道题后出现'}</div>
        <div class="rp-top-s">样本 ${st.total || 0} 题 · ${scopeName}</div>
      </div>
    </div>
    ${showRadar ? radarSvg(picked) : '<div class="empty-state">至少做 3 个模块，才能画出能力图</div>'}
    <div class="rp-legend"><i class="me"></i>我的 <i class="tg"></i>目标</div>
  </div>

  ${aiReviewBlock()}

  <div class="section-head"><h2 class="section-title">模块正确率</h2></div>
  <div class="card">${blend.some((m) => m.done) ? blend.filter((m) => m.done).sort((a, b) => b.c - a.c).map((m) => {
    const p = Math.round(m.rate * 100); const tg = m.target;
    return `<div class="rp-mod"><div class="subject-main"><div class="subject-title">${esc(m.chapter)}${m.thin ? ' <span class="tag">样本少</span>' : ''}</div>
      <div class="subject-sub">做 ${m.c}${m.priorW ? ` · 首测 ${m.priorW} 题` : ''} · 目标 ${tg}%</div>
      <div class="rp-bar"><i style="width:${p}%;background:${p >= tg ? 'var(--green)' : p >= tg - 20 ? 'var(--amber)' : 'var(--red)'}"></i><b class="rp-tick" style="left:${tg}%"></b></div></div>
      <div class="weak-pct">${p}%</div></div>`;
  }).join('') : '<div class="empty-state">还没有做题记录</div>'}</div>

  <div class="section-head"><h2 class="section-title">近 7 天</h2><span class="muted">做题量 / 正确率</span></div>
  <div class="card">
    <div class="rep-bars">${filled.map((x) => `<div class="rep-col"><div class="rep-v">${Number(x.c) || 0}</div><div class="rep-bar" style="height:${Math.max(6, Math.round((Number(x.c) || 0) / Math.max(1, ...filled.map((y) => Number(y.c) || 0)) * 82))}px;background:${x.c ? (pct(x) >= 60 ? 'var(--green)' : pct(x) >= 45 ? 'var(--amber)' : 'var(--red)') : 'var(--line)'}"></div><div class="rep-d">${esc(String(x.d).slice(5))}</div></div>`).join('')}</div>
  </div>`;
}

function renderWeeklyReport() {
  const w = S.weekly || null;
  const cur = (w && w.cur) || { n: 0, ok: 0, rate: 0, days: 0, medianSec: 0 };
  const prev = (w && w.prev) || { n: 0, ok: 0, rate: 0, days: 0, medianSec: 0 };
  const goal = Number(S.profile.dailyGoal) || 30;
  const weakMod = weakestModule(5);
  const weak = weakMod ? { chapter: weakMod.name, pct: weakMod.pct } : null;
  const wrongTotal = Number(S.wrongTotal) || 0;
  const verdict = !cur.n ? '这周还没开张' : cur.rate < 45 ? '还在打底' : cur.rate < 65 ? '进入提分期' : '节奏稳了';
  const line = !cur.n
    ? '先把今天的任务做掉，报告才有东西可算。'
    : cur.rate < 45
      ? '正确率 ' + cur.rate + '%，先把最弱的' + (weak ? '「' + weak.chapter + '」' : '基础模块') + '补到 50%，比刷新题划算。'
      : cur.rate < 65
        ? '正确率 ' + cur.rate + '%，这个分段最值钱的是错题：把错的彻底弄懂，比多刷 50 道新题涨得快。'
        : '正确率 ' + cur.rate + '%，保持节奏，重点转到限时和查漏。';
  const delta = (a, b) => (a - b > 0 ? '+' + (a - b) : a - b < 0 ? String(a - b) : '持平');
  const cmpRow = (v, label, d, unit) =>
    '<div><b>' + v + '</b><span>' + label + ' ' + d + (unit || '') + '</span></div>';
  const cmp = prev.n
    ? '<div class="card" style="margin-top:12px"><div class="subject-title">跟上周比</div>' +
      '<div class="rep-cmp">' +
      cmpRow(cur.n, '做题', delta(cur.n, prev.n)) +
      cmpRow(cur.rate + '%', '正确率', delta(cur.rate, prev.rate), '') +
      cmpRow(cur.days, '活跃', delta(cur.days, prev.days), ' 天') +
      '</div>' +
      '<div class="card-sub" style="margin-top:8px">上周 ' + prev.n + ' 题 · 正确率 ' + prev.rate + '% · 活跃 ' + prev.days + ' 天</div></div>'
    : '<div class="card" style="margin-top:12px"><div class="subject-title">跟上周比</div><div class="card-sub" style="margin-top:6px">上周没有记录，下周就能比了。</div></div>';

  const days = (w && w.daily) || [];
  const maxN = Math.max(1, ...days.map((d) => d.n));
  const rhythm = '<div class="card" style="margin-top:12px"><div class="subject-title">这一周的节奏</div>' +
    '<div class="rep-week">' + days.map((d) => {
      const h = d.n ? Math.max(18, Math.round((d.n / maxN) * 76)) : 6;
      const hit = d.n >= goal;
      return '<div class="rep-day"><i class="' + (d.n ? (hit ? 'hit' : '') : 'zero') + '" style="height:' + h + 'px"></i><b>' + d.d + '</b><span>' + (d.n || '') + '</span></div>';
    }).join('') + '</div>' +
    '<div class="card-sub" style="margin-top:6px">' + (w && w.bestDay && w.bestDay.n ? '最猛的一天：' + w.bestDay.d + '，' + w.bestDay.n + ' 题' : '这周还没开始记') +
    ' · 每日目标 ' + goal + ' 题 · 中位用时 ' + (cur.medianSec || 0) + ' 秒/题</div></div>';

  const mods = ((w && w.modules) || []).slice(0, 5);
  const modCard = mods.length ? '<div class="card" style="margin-top:12px"><div class="subject-title">模块在往哪走</div>' +
    mods.map((m) => {
      const d = m.delta;
      const tag = d === null ? '<em class="rep-tag">上周没做</em>' : d > 0 ? '<em class="rep-up">+' + d + 'pt</em>' : d < 0 ? '<em class="rep-down">' + d + 'pt</em>' : '<em class="rep-tag">持平</em>';
      return '<div class="rep-mod"><div class="rep-mod-l"><b>' + m.name + '</b><span>' + m.n + ' 题 · ' + m.rate + '%</span></div>' + tag + '</div>';
    }).join('') + '</div>' : '';

  const best = ((w && w.best) || []).slice(0, 1);
  const worst = ((w && w.worst) || []).slice(0, 2);
  const kpCard = (best.length || worst.length) ? '<div class="card" style="margin-top:12px"><div class="subject-title">这一周的考点</div>' +
    best.map((x) => '<div class="rep-mod"><div class="rep-mod-l"><b>' + x.name + '</b><span>本周 ' + x.n + ' 题</span></div><em class="rep-up">' + x.rate + '% 最稳</em></div>').join('') +
    worst.map((x) => '<div class="rep-mod"><div class="rep-mod-l"><b>' + x.name + '</b><span>本周 ' + x.n + ' 题</span></div><em class="rep-down">' + x.rate + '% 最弱</em></div>').join('') +
    '</div>' : '';

  const todo = [
    weak
      ? '<div class="plan-stage"><div class="subject-main"><div class="subject-title">补最弱：' + weak.chapter + '</div><div class="subject-sub">正确率 ' + weak.pct + '%</div></div><button class="btn btn-ghost btn-sm" data-act="weak" data-name="' + weak.chapter + '">去练</button></div>'
      : '',
    wrongTotal
      ? '<div class="plan-stage"><div class="subject-main"><div class="subject-title">清错题：' + wrongTotal + ' 道</div><div class="subject-sub">错过的题再错一次最不划算</div></div><button class="btn btn-ghost btn-sm" data-act="wrong-train">去清</button></div>'
      : '',
    '<div class="plan-stage"><div class="subject-main"><div class="subject-title">今日目标：' + goal + ' 题</div><div class="subject-sub">本周达标 ' + cur.days + '/7 天</div></div><button class="btn btn-primary btn-sm" data-act="daily-task">开做</button></div>',
  ].filter(Boolean).join('');

  return '<div class="page-head rep-hero"><div class="kicker">学习报告</div><h1 class="page-title">' + verdict + '</h1>' +
    '<div class="rp-line" style="margin-top:10px">' + line + '</div>' +
    '<div class="rp-meta">本周 ' + cur.n + ' 题 · 正确率 ' + cur.rate + '% · 活跃 ' + cur.days + ' 天</div></div>' +
    cmp + rhythm + modCard + kpCard +
    '<div class="subject-title" style="margin:18px 0 8px">下周做三件事</div>' +
    '<div class="card">' + (todo || '<div class="empty-state">做完几道题后，这里会给出三步待办</div>') + '</div>' +
    '<div class="card" style="margin-top:12px"><div class="subject-title">完整数据</div>' +
    '<div class="subject-sub" style="margin-top:4px">估分、六维能力图、模块正确率与趋势，都在学习统计里。</div>' +
    '<button class="btn btn-ghost btn-block" style="margin-top:10px" data-act="stats">打开学习统计 ›</button></div>';
}

function profileSummary(st) {
  const p=S.profile;
  const title=S.browsing?'还没设置备考计划':p.examName;
  const detail=S.browsing?'设置后可按考试科目练习':
    [p.examType,p.province,onlyWriting()?'按材料练习':'每日 '+p.dailyGoal+' 题'].filter(Boolean).join(' · ');
  const left=daysLeft();
  return `<div class="me-title"><h1>我的</h1><button class="profile-edit" data-act="profile">${S.browsing?'设置计划':'编辑档案'} ›</button></div>
    <section class="card profile-card study-summary">
      <div class="profile">
        <div class="subject-main"><div class="subject-title">${esc(title)}</div><div class="subject-sub">${esc(detail)}</div></div>
        ${S.browsing?'':`<button class="exam-countdown" data-act="profile">${left?`<span>距考试</span><b>${left} 天</b>`:`<span>${examDateStatus()}</span>`}</button>`}
      </div>
      <div class="me-goal">
        <button data-act="stats"><b>${st.total||0}</b><span>累计做题</span></button>
        <button data-act="stats"><b>${st.total?(st.rate||0)+'%':'—'}</b><span>正确率</span></button>
        <button ${st.wrong?'data-act="wrong-train"':'data-review-tab="wrong"'} class="me-goal-wrong"><b>${st.wrong||0}</b><span>错题</span></button>
      </div>
    </section>`;
}
function renderMe() {
  if (S.meView === 'ai') return renderAiSettings();
  if (S.meView === 'backup') return renderDataPage();
  if (S.meView === 'stats') return renderStatsPage();
  if (S.meView === 'report') return renderWeeklyReport();
  const theme = document.documentElement.getAttribute('data-theme') || 'light';
  const st = S.stats || {};
  return `
  ${profileSummary(st)}
  <div class="section-head"><h2 class="section-title">阅读与练习</h2><span class="setting-instruction">点整行可切换</span></div>
  <div class="card preference-card">${preferences.rows(S.settings)}</div>
  <div class="section-head"><h2 class="section-title">外观与字号</h2></div>
  <div class="card">
    <div class="filter-label" style="margin-top:0">外观</div>
    <div class="theme-row">${(() => {
      const auto = (() => { try { return !localStorage.getItem('theme'); } catch { return true; } })();
      const cur = auto ? 'auto' : theme;
      return [['light', '日间白'], ['dark', '夜间墨'], ['auto', '跟随系统']].map(([k, t]) => `<button class="chip ${cur === k ? 'active' : ''}" data-theme-set="${k}" aria-pressed="${cur===k}">${t}</button>`).join('');
    })()}</div>
    <div class="filter-label">正文字号</div>
    <div class="theme-row">${[['s', '小'], ['m', '中'], ['l', '大']].map(([k, t]) => `<button class="chip ${(k === 'm' ? (S.settings.fs !== 's' && S.settings.fs !== 'l') : S.settings.fs === k) ? 'active' : ''}" data-fs="${k}" aria-pressed="${k===(S.settings.fs||'m')}">${t}</button>`).join('')}</div>
  </div>
  <div class="section-head"><h2 class="section-title">学习数据</h2></div>
  <div class="card menu-card">
    <div class="menu-row" data-act="stats"><div class="menu-ico" style="background:var(--primary-soft);color:var(--primary)">${iconSvg('chart')}</div><div class="subject-main"><div class="subject-title">学习统计</div><div class="subject-sub">估分 · 六维能力图 · 模块正确率</div></div><span class="chev">›</span></div>
    <div class="menu-row" data-act="report"><div class="menu-ico" style="background:var(--amber-soft);color:#9a6700">${iconSvg('flag')}</div><div class="subject-main"><div class="subject-title">学习报告</div><div class="subject-sub">本周结论 · 跟上周比 · 三步待办</div></div><span class="chev">›</span></div>
    <div class="menu-row" data-act="ai"><div class="menu-ico" style="background:var(--amber-soft);color:#9a6700">${iconSvg('bot')}</div><div class="subject-main"><div class="subject-title">AI 设置</div><div class="subject-sub">解析 · 批改 · 模型与 Key</div></div><span class="chev">›</span></div>
  </div>
  <div class="section-head"><h2 class="section-title">数据与维护</h2></div>
  <div class="card menu-card">
    <div class="menu-row" data-act="correction-drafts"><div class="menu-ico" style="background:var(--primary-soft);color:var(--primary)">${iconSvg('flag')}</div><div class="subject-main"><div class="subject-title">纠错草稿</div><div class="subject-sub">预览、提交或移除本机保存的纠错</div></div><span class="chev">›</span></div>
    <div class="menu-row" data-act="backup"><div class="menu-ico" style="background:var(--green-soft);color:var(--green)">${iconSvg('database')}</div><div class="subject-main"><div class="subject-title">数据与备份</div><div class="subject-sub">导出到文件 · 换机迁移 · 每周自动存档</div></div><span class="chev">›</span></div>
    ${window.AppUpdate ? `<div class="menu-row" data-act="update"><div class="menu-ico" style="background:var(--primary-soft);color:var(--primary)">${iconSvg('cloud')}</div><div class="subject-main"><div class="subject-title">检查题库更新</div><div class="subject-sub">只更新题库数据，不动 App</div></div><span class="chev">›</span></div>` : ''}
    ${window.AppUpdate ? `<div class="menu-row" data-act="app-update"><div class="menu-ico" style="background:var(--amber-soft);color:#9a6700">${iconSvg('download')}</div><div class="subject-main"><div class="subject-title">检查 App 新版本</div><div class="subject-sub">当前 v${APP_VERSION}${window.__NEW_APP_VER ? ` · 有新版本 ${esc(window.__NEW_APP_VER)}` : ''}</div></div><span class="chev">›</span></div>` : ''}
    ${window.NativeMedia ? `<div class="menu-row" data-act="media-audit"><div class="menu-ico" style="background:var(--primary-soft);color:var(--primary)">${iconSvg('image')}</div><div class="subject-main"><div class="subject-title">检查相册里的 App 图片</div><div class="subject-sub">只核对内置题图副本，勾选后再次确认</div></div><span class="chev">›</span></div>` : ''}
    <div class="menu-row" data-act="about"><div class="menu-ico">${iconSvg('info')}</div><div class="subject-main"><div class="subject-title">关于上岸</div><div class="subject-sub">v${APP_VERSION} · 题库数据仅个人学习使用</div></div><span class="chev">›</span></div>
    ${window.__LAB__ ? `<div class="menu-row" data-act="lab-open"><div class="menu-ico" style="background:rgba(224,163,46,.14);color:#B87B14">${iconSvg('sparkle')}</div><div class="subject-main"><div class="subject-title">实验室 · 自学习引擎</div><div class="subject-sub">测试版专用 · 用自己的记录回测能力模型</div></div><span class="chev">›</span></div>` : ''}
  </div>`;
}

/* ---------- 路由 ---------- */
function go(tab) {
  // 切页时先收掉弹层：弹层是全局的，页面换了它还挂着会盖住新页面。
  if (!$('#sheet').hidden) closeSheet();
  const sameTab = S.tab === tab;
  if (!sameTab) dismissPracticeHint();
  const keepTop = sameTab ? (window.scrollY || document.documentElement.scrollTop || 0) : 0;
  S.tab = tab;
  refreshView(keepTop);
}
function refreshView(keepTop = window.scrollY || document.documentElement.scrollTop || 0) {
  const tab = S.tab;
  const renders = { home: renderHome, library: renderLibrary, review: renderReview, exam: renderExam, me: renderMe };
  $('#view').innerHTML = renders[tab]();
  materials.mount($('#view'));
  watchHomeExam();
  document.querySelectorAll('#tabbar .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  // 同一个 tab 内重绘（展开、折叠、切设置项）保持原地；只有真正换页才回顶部
  window.scrollTo(0, keepTop);
}

/* ---------- 练习 ---------- */
async function startPracticeByUrl(url, title, subject, kind = '', kp = '') {
  $('#practice').hidden = false;
  $('#p-body').innerHTML = '<div class="spinner"></div><div class="loading-msg">正在取题…</div>';
  const busy = busyShow('正在取题', title || '');
  try {
    const dedupe = !['review', 'paper', 'smart'].includes(kind);
    const want = dedupe ? Number((/[?&]n=(\d+)/.exec(url) || [])[1] || 0) : 0;
    let qs = await api(url);
    if (dedupe && want > 0 && Array.isArray(qs) && qs.length) {
      const done = await doneIdSet();
      if (done.size) {
        const seen = new Set();
        const pool = [];
        const take = (arr) => {
          for (const group of practiceState.wholeGroups(arr)) {
            const ids = group.map(q => String(q.id ?? q.questionId));
            if (ids.some(id => done.has(id)||seen.has(id))) continue;
            ids.forEach(id => seen.add(id));
            pool.push(group);
          }
        };
        take(qs);
        const goal=Math.min(want,qs.length);
        for (let round = 0; round < 3 && pool.flat().length < goal; round++) {
          try { take(await api(url)); } catch { break; }
        }
        const fresh = practiceState.withinLimit(pool, goal);
        if (fresh.length) qs=fresh;
      }
    }
    if (!Array.isArray(qs) || !qs.length) { toast('暂无题目'); $('#practice').hidden = true; return; }
    if (kind==='custom' && want>qs.length) {
      title = '自定义 '+qs.length+' 题';
      toast('本轮符合条件的可用题目 '+qs.length+' 道，目标 '+want+' 道',3500);
    }
    startPractice(qs, title, subject, kind, null, kp);
  } catch (e) { toast(e.message); $('#practice').hidden = true; }
  finally { busy.done(); }
}

// 跟随记录存储的快照失效规则。刚完成一轮、导入或撤销后，下一轮立即使用最新的已做题号。
const doneIndexes = new WeakMap();
async function doneIdSet() {
  const store = window.__LOCAL_STORE__;
  if (!store) return new Set();
  try {
    const rows = store.recordSnapshot ? await store.recordSnapshot() : await store.getAll('records');
    // 同一快照只追加新记录。替换后旧数组和对应的索引一起释放。
    let doneIndex = doneIndexes.get(rows);
    if (!doneIndex || doneIndex.length > rows.length) {
      doneIndex = { length: 0, set: new Set() };
      doneIndexes.set(rows, doneIndex);
    }
    for (let n = doneIndex.length; n < rows.length; n++) {
      const id = rows[n].questionId ?? rows[n].question_id;
      if (id != null) doneIndex.set.add(String(id));
    }
    doneIndex.length = rows.length;
    return doneIndex.set;
  } catch { return new Set(); }
}
function startPractice(qs, title, subject, kind = '', restore = null, kp = '') {
  if (examSubmitting) return;
  dismissPracticeHint();
  $('#search-input')?.blur();
  pauseAutoNext();
  // /api/practice 回来的是 id，POST /api/records 要的是 questionId —— 在这一层统一好，
  // 免得每条调用链各自记得该用哪个字段（两侧都传，兼容老数据）
  qs = (qs || []).map((q) => (q && q.questionId == null && q.id != null) ? Object.assign({}, q, { questionId: q.id }) : q);
  const P = S.practice;
  P.tasks?.cancelAll();
  P.tasks = practiceState.questionTasks(P);
  P.gradeLoading = false;
  P.submissionId = restore?.submissionId || (Date.now() + '-' + Math.random().toString(36).slice(2));
  P.recorded = restore?.recorded || {};
  P.reviewUpdated = restore?.reviewUpdated || {};
  P.deadline = 0;
  P.checking = false;
  P.leaveAfterCheck = false;
  P.paperYear = Number(restore?.paperYear) || 0;
  P.paperRegion = restore?.paperRegion || '';
  P.open = true; P.qs = qs; P.idx = 0; P.selected = null; P.confirmed = false; P.answers = {}; P.results = []; P.feedback = null; P.elapsed = 0; P.ai = ''; P.aiLoading = false; P.aiChat = []; P.aiError = ''; P.aiCached = false; P.title = title || '练习'; P.subject = subject || ''; P.kind = kind; P.kp = kp || ''; P.lastWrongIds = []; P.exam = false; P.remaining = 0; P.limitSec = 0; P.qCost = {}; P.flagged = {}; P.paperId = 0; P.qStart = Date.now();
  if (restore) {
    P.idx = Math.min(Math.max(0, Number(restore.idx) || 0), qs.length - 1);
    P.answers = restore.answers || {};
    P.elapsed = Number(restore.elapsed) || 0;
    P.exam = !!restore.exam;
    P.remaining = Number(restore.remaining) || 0;
    P.limitSec = Number(restore.limitSec) || 0;
    P.flagged = restore.flagged || {};
    P.qCost = restore.qCost || {};
    P.kp = restore.kp || P.kp;
    if (P.exam) {
      P.deadline = Number(restore.deadline) || Date.now() + P.remaining * 1000;
      P.remaining = practiceState.remainingSeconds(P);
    }
    P.paperId = Number(restore.paperId) || 0;
    loadAnswerState();
  }
  startPracticeTimer(P);
  if (P.kind !== 'lookup' && P.kind !== 'writing') {
    try { localStorage.setItem('sg_last', JSON.stringify({ subject, title: P.title, ts: Date.now() })); } catch { /* ignore */ }
  }
  $('#practice').hidden = false;
  renderPractice();
  saveSession();
  if (P.exam && P.remaining <= 0) submitExam();
}
function startPracticeTimer(P) {
  clearInterval(P.timer);
  P.timer = setInterval(() => {
    if (!P.open || document.hidden) return;
    if (P.exam) {
      P.remaining = practiceState.remainingSeconds(P);
      const t = $('#p-timer');
      if (t) { t.textContent = fmtTime(P.remaining); t.style.color = P.remaining <= 60 ? 'var(--red)' : ''; }
      if (P.remaining <= 0) submitExam();
    } else {
      P.elapsed++;
      const t = $('#p-timer');
      if (t) t.textContent = fmtTime(P.elapsed);
    }
  }, 1000);
}
function currentQ() { return S.practice.qs[S.practice.idx]; }

function aiRichText(text) {
  const lines = esc(String(text || '')).split('\n');
  let html = '';
  let inList = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      if (inList) { html += '</div>'; inList = false; }
      continue;
    }
    const m = line.match(/^\s*(?:[-•*]|\d+[.、)])\s+(.*)$/);
    if (m) {
      if (!inList) { html += '<div class="ai-list">'; inList = true; }
      html += `<div class="ai-li">${m[1].replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')}</div>`;
    } else {
      if (inList) { html += '</div>'; inList = false; }
      html += `<p>${line.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')}</p>`;
    }
  }
  if (inList) html += '</div>';
  return html;
}
function renderAiStructured(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const parts = raw.split(/【([^】\n]{1,20})】/);
  if (parts.length >= 3) {
    let html = '';
    for (let i = 1; i < parts.length; i += 2) {
      const title = parts[i];
      const body = (parts[i + 1] || '').trim();
      if (!body) continue;
      html += `<div class="ai-sec"><div class="ai-sec-title">${esc(title)}</div><div class="ai-sec-body">${aiRichText(body)}</div></div>`;
    }
    if (html) return html;
  }
  return `<div class="ai-sec"><div class="ai-sec-body">${aiRichText(raw)}</div></div>`;
}
// 第 1 题的「上一题」应当禁用——点了没反应会让人以为卡了
function prevBtn() {
  const dis = S.practice.idx === 0 ? ' disabled' : '';
  return `<button class="btn btn-ghost" data-prev${dis}>上一题</button>`;
}

// 资料分析的材料动辄两三屏（三段文字 + 一张表），直接铺在题干下面会把选项挤到屏幕外，
// 做一题要上下滚三四次。这里限高 + 内部滚动：短材料原样显示，长材料在框里滚。
// 标题上标字数和是否可滚，用户一眼知道「还有内容」。
function renderMaterial(q) { return materials.render(q); }

async function writingQuestion(subject, known=new Set()) {
  const list=await api('/api/practice?subject='+encodeURIComponent(subject)+'&n=15&mock=0&materialOnly=1&custom=1');
  return list.find(r=>!r.blocked && r.material?.trim() && !known.has(String(r.id)) &&
    grading.questionKind(r)==='subjective' && !(r.groupTotal>1));
}
async function skipMissingMaterial(button) {
  const p=S.practice, q=currentQ(), session=p.tasks;
  if (!p.open || p.exam || !q || p.checking || button.disabled) return;
  if (p.idx<p.qs.length-1) { moveToQuestion(p.idx+1); return; }
  const subject=q.subject||p.subject, known=new Set(p.qs.map(row=>String(row.id)));
  button.disabled=true;
  button.textContent='正在找有材料的题…';
  const valid=()=>p.open && p.tasks===session && currentQ()===q;
  try {
    const next=await writingQuestion(subject,known);
    if (!valid()) return;
    if (!next) { toast('暂未找到同科目材料题，已保留进度。'); return; }
    if (p.kind==='lookup'||p.kind==='writing') {
      leavePractice();
      if (!p.open) startPractice([next],'材料专项',subject,'practice');
    } else {
      // 追加可读题，不覆盖原题、原稿，也不记录跳过的题为错题。
      p.qs.push({...next,questionId:next.id});
      moveToQuestion(p.qs.length-1);
    }
  } catch { if (valid()) toast('换题失败，请稍后重试'); }
  finally { button.disabled=false; button.textContent='换一题'; }
}

function expandMaterial(button, expanded) {
  const box = button.closest('.q-material');
  box.classList.toggle('expanded',expanded);
  button.setAttribute('aria-expanded',String(expanded));
  button.textContent = expanded ? '收起' : '展开';
  button.setAttribute('aria-label',button.textContent+'材料');
}

// 题型标签：以前一律写死「单项选择」，多选题、判断题都跟着错标。
// 题干自带「(不定项选择)」这类前缀时以它为准，并把前缀从正文里去掉，免得一行里两次题型。
const TYPE_PREFIX = /^[（(]\s*(不定项选择|多项选择|单项选择|单选|多选|判断)\s*[）)]\s*/;
function optionsOf(q) { return grading.optionsOf(q); }
function isMultiOf(q) { return grading.isMultiOf(q); }
const selArr = (s) => (Array.isArray(s) ? s : s == null ? [] : [s]);
const hasSel = (s) => (Array.isArray(s) ? s.length > 0 : s != null && s !== '');
function typeTagOf(q) {
  return {judge:'判断题',multi:'多项选择',variable:'不定项选择',subjective:'主观题',single:'单项选择'}[grading.questionKind(q)];
}
/** 题后参照统计（本地口径）：考点上的历史正确率 + 这道题的易错项。
 *  注意措辞是「你」，不是「全站」——离线题库只有本机数据。 */
function refStatLine(ref, feedback) {
  if (!ref) return '';
  const parts = [];
  if (ref.kp && ref.kp.n) {
    const pct = Math.round((ref.kp.ok / ref.kp.n) * 100);
    parts.push(`考点 <b>${esc(ref.kp.name)}</b> · 你在这个考点正确率 <b>${pct}%</b>（${ref.kp.n} 题）`);
  }
  if (ref.q && ref.q.wrong > 0 && Number.isInteger(ref.q.top) && ref.q.top>=0 && ref.q.top<8 &&
      feedback?.correct?.length && !feedback.correct.includes(ref.q.top)) {
    parts.push(`易错项 <b>${'ABCDEFGH'[ref.q.top]}</b>（你 ${ref.q.topN} 次选了它）`);
  }
  if (!parts.length) return '';
  return `<div class="ref-stat">${parts.join(' · ')}</div>`;
}
const optionLetters = values=>values.map(i=>'ABCDEFGH'[i]).join('、');

function renderVerdict(fb, view, cost) {
  const {selected,correct,missed,extra}=view;
  const partial = fb.ok===false && missed.length && !extra.length;
  const tone = fb.ok==null ? 'neutral' : fb.ok ? 'ok' : partial ? 'partial' : 'no';
  const title = fb.ok==null ? '无法判分 · 答案缺失或与选项不符' : fb.ok ? '答对了' :
    !selected.length ? '未作答' : [
      extra.length ? '错选了 '+optionLetters(extra) : '',
      missed.length ? '漏选了 '+optionLetters(missed) : '',
    ].filter(Boolean).join('，') || '未答对';
  return `<div class="feedback ${tone}" role="status">
    <div class="fb-heading"><strong class="fb-title">${title}</strong>${cost>0 ? `<span class="fb-cost">用时 ${fmtCost(cost)}</span>` : ''}</div>
    <div class="fb-compare"><span>你的选择 <b>${optionLetters(selected)||'—'}</b></span>
      <span>正确答案 <b>${optionLetters(correct)||'见解析'}</b></span>${fb.slow ? '<span class="tag warn">比平时慢</span>' : ''}</div>
  </div>`;
}

function renderQuestionBlock(q, fb, view = grading.choiceFeedback(fb,optionsOf(q).length,isMultiOf(q))) {
  const P = S.practice;
  const options = optionsOf(q);
  const opts = options.map((o, i) => {
    const {cls,label} = view.options[i];
    return `<div class="option static ${cls}"><span class="key">${'ABCDEFGH'[i]}</span><span class="txt">${renderOption(optRich(q, o, i))}</span>${label ? `<span class="opt-note">${label}</span>` : ''}</div>`;
  }).join('');
  const tagText = typeTagOf(q, options);
  const stemHtml = blankify(q.contentHtml
    ? materialText(q.contentHtml).replace(TYPE_PREFIX, '')
    : esc(materialText(q.content).replace(TYPE_PREFIX, '')));
  // 出处标识只放在题干最前面，不写进 content：题库里同一道题可能属于多套卷，
  // 写死会把「跨卷复用」改错，也会污染搜索与指纹匹配。
  const src = q.sourceTag ? `<span class="q-src">${esc(q.sourceTag)}</span>` : '';
  return `<div class="q-meta"><span class="tag">${esc(q.chapter || '')}</span><span class="tag">${tagText}</span>${q.difficulty > 0 ? `<span class="tag">难度 ${q.difficulty}</span>` : ''}${P.exam ? '<span class="tag warn">考试</span>' : ''}</div><div class="q-stem">${src}${safeHtml(stemHtml)}</div>${renderMaterial(q)}${opts}`;
}
/** 填空横线：题库里的空是 <u> </u>（只含一个空格），在手机上短到看不见。
 *  统一换成定宽的下划线块；纯文本里的 ＿＿＿＿ 也一并处理。 */
function blankify(html) {
  let out = String(html == null ? '' : html);
  out = out.replace(/<u>\s*<\/u>/g, '<u class="blk"></u>');
  out = out.replace(/＿{2,}/g, '<u class="blk"></u>');
  out = out.replace(/_{3,}/g, '<u class="blk"></u>');
  return out;
}

// 选项、收藏或解析更新会重绘整题，保留同一道材料的阅读位置和键盘焦点。
let renderedQuestion,renderedTasks;
function renderPractice() {
  const P=S.practice, q=currentQ();
  if (!q) return;
  const body=$('#p-body'), acts=$('#p-actions');
  const same=renderedQuestion===q && renderedTasks===P.tasks;
  if (same && body.querySelector('#grade-input')) saveCurrentAnswer();
  const old=same && body.querySelector('.q-material.tall');
  const expanded=old && old.classList.contains('expanded');
  const scroll=old && old.querySelector('.q-material-body').scrollTop;
  const focused=same && document.activeElement?.matches('[data-opt]') ? Number(document.activeElement.dataset.opt) : -1;
  paintPractice(P,q,body,acts);
  materials.mount(body,!P.exam);
  if (!P.exam && !P.confirmed && !acts.querySelector('[data-next]') && P.idx===P.qs.length-1) {
    body.insertAdjacentHTML('beforeend','<button class="end-link" data-act="finish-practice">结束练习</button>');
  }
  renderedQuestion=q;
  renderedTasks=P.tasks;
  acts.dataset.count=String(acts.childElementCount);
  const material=body.querySelector('[data-material-toggle]');
  if (material && expanded) expandMaterial(material,true);
  if (material && scroll) body.querySelector('.q-material-body').scrollTop=scroll;
  if (!same) body.scrollTop=0;
  if (focused>=0) body.querySelectorAll('[data-opt]')[focused]?.focus({preventScroll:true});
}

function reviewActions(P,q) {
  const faved = S.favIds?.has(String(q.id)) || false;
  return `${prevBtn()}<button class="btn btn-ghost" data-act="fav-toggle" aria-pressed="${faved}">${faved?'已收藏':'收藏'}</button>
    <button class="btn btn-ghost" data-act="note-edit">笔记</button>
    <button class="btn btn-primary" data-next>${P.idx >= P.qs.length - 1 ? '完成本轮' : '下一题'}</button>`;
}

function paintPractice(P,q,body,acts) {
  const answeredCount = Object.values(P.answers || {}).filter((a) => hasSel(a.selected)||a.text?.trim()).length;
  $('#p-count').textContent = `${P.idx + 1} / ${P.qs.length}`;
  $('#p-bar').style.width = `${((P.exam ? answeredCount : P.idx + (P.confirmed ? 1 : 0)) / P.qs.length) * 100}%`;
  $('#p-timer').textContent = fmtTime(P.exam ? P.remaining : P.elapsed);
  $('#p-timer').style.color = P.exam && P.remaining <= 60 ? 'var(--red)' : '';
  const flagEl = $('#p-flag-btn');
  if (flagEl) flagEl.classList.toggle('on', !!(P.flagged || {})[P.idx]);
  if (flagEl) flagEl.setAttribute('aria-pressed',String(!!P.flagged?.[P.idx]));
  const options = optionsOf(q);
  // 背题模式：不答题，直接连题带解析一起看。答案从 /api/question 取（按题干缓存），
  // 拿不到就退化成「只有题干 + 解析」，不影响阅读。
  if (S.settings.recite && !P.exam && !['writing','composition'].includes(P.kind)) {
    const at = P.idx;
    if (q.__ans === undefined) {
      q.__ans = null;
      api(questionUrl(q.id, q.paperId)).then((full) => {
        if (!full) return;
        q.__ans = { answer: full.answer || '', answerIndex: Number.isFinite(full.answerIndex) ? full.answerIndex : -1 };
        if (S.practice.open && S.practice.idx === at && currentQ() === q) renderPractice();
      }).catch(() => {});
    }
    const fb = grading.checkAnswer({ ...q, ...q.__ans }, []);
    body.innerHTML = `<div class="card-sub" style="margin:-4px 0 10px;color:var(--brand)">背题模式 · 直接看答案和解析${qCostOf(P.idx) > 0 ? ` · 用时 ${fmtCost(qCostOf(P.idx))}` : ''}</div>${renderQuestionBlock(q, fb)}${renderAnalysisBlock(q, fb, '<button class="btn btn-ghost btn-sm" data-act="similar">同考点再练</button><button class="btn btn-ghost btn-sm" data-act="correction">纠错</button>', qCostOf(P.idx))}`;
    acts.innerHTML = reviewActions(P,q);
    return;
  }
  if (P.exam || !P.confirmed) {
    const picked = selArr(P.selected);
    const multi = isMultiOf(q);
    const judge = grading.questionKind(q) === 'judge';
    // 考试时最容易看错题型：多选/判断必须在题号下面一眼能看到，不能只靠一个小灰标签
    const typeBadge = `<span class="tag${multi ? ' multi' : judge ? ' judge' : ''}">${typeTagOf(q)}</span>`;
    // 真题 / 模拟：标题里带「模拟」的算模拟卷，其余（含考生回忆版）都算真题
    const paperName = String(q.paperName || P.title || '');
    const mockBadge = /模拟/.test(paperName)
      ? '<span class="tag warn">模拟题</span>'
      : paperName
        ? '<span class="tag ok">真题</span>'
        : '';
    const hint = multi ? `<div class="q-hint ${P.exam ? 'exam' : ''}">${P.exam ? '请选择全部正确选项，漏选或多选不得分' : '请选择全部正确选项，再点「确认答案」'}</div>` : '';
    const faved = S.favIds && S.favIds.has(String(q.id));
    const tools = `<div class="q-tools"><button class="link-sm ${faved ? 'on' : ''}" data-act="fav-toggle" aria-pressed="${faved}">${faved ? '★ 已收藏' : '☆ 收藏'}</button><button class="link-sm" data-act="note-edit">✎ 笔记</button></div>`;
    body.innerHTML = `<div class="q-meta">${mockBadge}<span class="tag">${esc(q.chapter || '')}</span>${typeBadge}${q.difficulty > 0 ? `<span class="tag">难度 ${q.difficulty}</span>` : ''}${P.exam ? '<span class="tag warn">考试</span>' : ''}</div><div class="q-stem">${q.sourceTag ? `<span class="q-src">${esc(q.sourceTag)}</span>` : ''}${safeHtml(blankify(materialText(q.contentHtml || esc(q.content || '')).replace(TYPE_PREFIX,'')))}</div>${renderMaterial(q)}${hint}${options.map((o, i) => `<button class="option ${picked.includes(i) ? 'selected' : ''}" data-opt="${i}" aria-pressed="${picked.includes(i)}"><span class="key">${'ABCDEFGH'[i]}</span><span class="txt">${renderOption(optRich(q, o, i))}</span></button>`).join('')}${options.length ? '' : gradeBox(q)}${P.exam ? '' : tools}`;
    if (P.exam) acts.innerHTML = `${prevBtn()}<button class="btn btn-primary" data-next>${P.idx >= P.qs.length - 1 ? '交卷' : '下一题'}</button>`;
    else if (options.length && S.settings.instant && !multi) {
      acts.innerHTML = `${prevBtn()}<span class="instant-hint">点选即判题</span>`;
    }
    else if (options.length) acts.innerHTML = `${prevBtn()}<button class="btn btn-primary" data-confirm ${hasSel(P.selected) ? '' : 'disabled'}>确认答案</button>`;
    else acts.innerHTML = `${prevBtn()}<button class="btn btn-ghost" data-act="show-answer">参考答案</button><button class="btn btn-primary" data-act="ai-grade" ${P.gradeLoading ? 'disabled' : ''}>${P.gradeLoading ? '批改中…' : 'AI 批改'}</button>`;
  } else {
    const fb = P.feedback || {};
    // 进阶解析（考点/秒杀/步骤/陷阱/母题），来源 question_deep，按题缓存
    const deep = (S.deepCache || {})[q.id];
    const deepCard = deep ? `<div class="explain" style="margin-top:12px"><h4>进阶解析</h4>
      ${deep.kadian ? `<div class="card-sub" style="margin-bottom:10px">考点 · ${esc(deep.kadian)}</div>` : ''}
      ${deep.fastest ? `<div style="margin-bottom:10px"><b style="color:var(--primary)">⚡ 秒杀</b><p style="white-space:pre-wrap;margin-top:4px">${esc(deep.fastest)}</p></div>` : ''}
      ${deep.reasoning ? `<div style="margin-bottom:10px"><b>解题步骤</b><p style="white-space:pre-wrap;margin-top:4px">${esc(deep.reasoning)}</p></div>` : ''}
      ${deep.pitfalls ? `<div style="margin-bottom:10px"><b style="color:var(--red)">⚠ 易错点</b><p style="white-space:pre-wrap;margin-top:4px">${esc(deep.pitfalls)}</p></div>` : ''}
      ${deep.mother ? `<div><b>母题模板</b><p style="white-space:pre-wrap;margin-top:4px">${esc(deep.mother)}</p></div>` : ''}
    </div>` : '';
    const aiCard = `<div class="ai-card"><div class="ai-head"><span class="ai-badge">AI 讲题</span>${P.aiCached ? '<span class="tag ok">缓存</span>' : ''}<span class="ai-sub">换个方式讲这道题</span><button class="btn btn-ghost btn-sm" data-act="ai-explain" ${P.aiLoading ? 'disabled' : ''}>${P.aiLoading ? '解析中…' : P.ai ? '重新讲' : '听一遍'}</button></div>${P.aiLoading ? `<div class="ai-loading"><span class="spinner ai-spinner"></span><span>AI 正在拆解题目…</span></div>` : ''}${P.ai ? `<div class="ai-sections">${renderAiStructured(P.ai)}</div>` : ''}${P.ai ? `<div class="ai-chat"><div class="ai-chat-title">继续追问</div>${P.aiChat.map((m) => `<div class="ai-chat-bubble ${m.role}">${m.role === 'assistant' ? aiRichText(m.content) : esc(m.content)}</div>`).join('')}${P.aiLoading ? `<div class="ai-chat-loading"><span class="spinner ai-spinner"></span> AI 正在回答…</div>` : ''}<div class="ai-chat-input"><input id="ai-chat-input" class="field" value="${esc(P.answers[P.idx]?.chatDraft || '')}" placeholder="还有哪里不懂？继续问"><button class="btn btn-primary btn-sm" data-act="ai-send" ${P.aiLoading ? 'disabled' : ''}>发送</button></div></div>` : ''}</div>`;
    const view = grading.choiceFeedback(fb,options.length,isMultiOf(q));
    body.innerHTML = `${renderQuestionBlock(q, fb, view)}
      ${renderVerdict(fb,view,qCostOf(P.idx))}
      <div id="p-reference">${refStatLine(q.__ref,fb)}</div>
      ${renderAnalysisBlock(q, fb, '<button class="btn btn-ghost btn-sm" data-act="similar">同考点再练</button><button class="btn btn-ghost btn-sm" data-act="correction">纠错</button>', qCostOf(P.idx))}${deepCard}${aiCard}`;
    acts.innerHTML = reviewActions(P,q);
  }
}
async function confirmAnswer() {
  const P = S.practice; const q = currentQ();
  if (!hasSel(P.selected) || P.confirmed || P.checking || P.exam) return;
  const token = P.submissionId, index = P.idx;
  const autoEpoch = autoNextEpoch;
  const same = () => P.open && P.submissionId === token && P.idx === index && P.qs[index] === q;
  P.checking = true;
  tickQCost();
  try {
    const r = await api('/api/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: q.id, paperId: q.paperId, selected: P.selected }) });
    if (!same()) return;
    if (!r || ![true,false,null].includes(r.ok)) throw new Error('判分数据不完整');
    if (r.ok != null) {
      await api('/api/records', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: q.id, paperId: q.paperId, subject: q.subject || P.subject, chapter: q.chapter, type: q.type, selected: selArr(P.selected), attemptId: token+'-'+index, correct: r.ok, costMs: qCostOf(P.idx), diff: Number(q.difficultyEst || q.difficulty || 5), autoDrop: S.settings.dropFixed !== false }) });
      if (!same()) return;
      P.results.push(r.ok);
    }
    P.feedback = r; P.confirmed = true;
    // 用时进复习模型：答对但明显超时 → 只记成功不升档
    const rev = r.ok == null ? null : updateReview(q.id, r.ok, qCostOf(P.idx), q.difficulty,q.paperId);
    if (rev && rev.slow) r.slow = true;
    saveCurrentAnswer();
    renderPractice();
    saveSession();
    // 答对才自动翻页：先让人看到「✓ 答对了」停 1.2 秒；答错必须停在解析上，
    // 否则连错的题一闪而过，复盘等于没有。考试模式一律不自动跳（会吞掉检查时间）。
    if (r.ok && !P.exam && S.settings.autoNext && autoEpoch === autoNextEpoch && $('#sheet').hidden) {
      clearTimeout(S.autoNextTimer);
      const at = P.idx;
      S.autoNextTimer = setTimeout(() => {
        const C = S.practice;
        if (!same() || !C.confirmed || C.idx !== at || document.hidden || !$('#sheet').hidden ||
            autoEpoch !== autoNextEpoch || !S.settings.autoNext) return;
        if (C.idx >= C.qs.length - 1) { practiceHint('这轮做完了，点「完成本轮」看报告'); return; }
        nextQuestion();
      }, 1200);
    }
    // 拉取深度解析（考点/秒杀/陷阱/母题），拿到后补渲染
    if (!S.deepCache) S.deepCache = {};
    if (!S.deepCache[q.id]) {
      api(questionUrl(q.id, q.paperId))
        .then((full) => {
          if (full?.deep) {
            S.deepCache[q.id] = full.deep;
            if (same()) renderPractice();
          }
        })
        .catch(() => {});
    }
    // 实验版（0.7）：逐题喂能力账本，答完这道账本就变，不用等整轮结束
    if (r.ok != null && window.__ENGINE_ON__ && window.__ENGINE2__) {
      const kpName = q.kp || P.kp || '';
      if ((kpName || q.chapter) && !q.__fed) {
        let oc = 0;
        try { oc = Array.isArray(q.options) ? q.options.length : JSON.parse(q.options || '[]').length; } catch { oc = 0; }
        try {
          window.__ENGINE2__.recordAnswered([{
            kp: kpName, sub: q.subject || P.subject || '', chapter: q.chapter,
            type: q.type, optionCount: oc, y: r.ok ? 1 : 0, ts: Date.now(), qid: q.id,
          }]);
          q.__fed = true;
        } catch { /* 实验功能失败不影响正常流程 */ }
      }
    }
    // 参照统计（本地口径）：这道题所在考点上你的历史正确率、这道题你常错在哪个选项。
    // 明确不是「全站正确率」——离线题库没有别人数据，标成全站就是编数字。
    api('/api/refstats?ids='+encodeURIComponent(q.id)+'&paperId='+encodeURIComponent(q.paperId || '')).then((st) => {
      if (!st) return;
      const kpName = Object.keys(st.kp || {})[0] || '';
      q.__ref = { kp: kpName ? { name: kpName, ...st.kp[kpName] } : null, q: (st.q || {})[q.id] || null };
      const slot = same() && $('#p-reference');
      if (slot) slot.innerHTML = refStatLine(q.__ref,r);
    }).catch(() => {});
    saveSession();
  } catch (e) {
    if (same()) toast('判分或保存失败，请重试。' + e.message);
  } finally {
    if (P.submissionId === token) {
      P.checking = false;
      if (P.leaveAfterCheck && same()) {
        P.leaveAfterCheck=false;
        if (P.confirmed) leavePractice();
      }
    }
  }
}
let writingTimer;
document.addEventListener('input',event=>{
  const box=event.target;
  if (box.id!=='grade-input' || !S.practice.open) return;
  saveCurrentAnswer();
  clearTimeout(writingTimer);
  writingTimer=setTimeout(()=>{
    if (box.isConnected && S.practice.open && !examSubmitting) saveSession();
  },350);
});
function moveToQuestion(idx) {
  pauseAutoNext();
  if (S.practice.checking || examSubmitting) return;
  const P = S.practice;
  if (!P.open || !Number.isInteger(idx) || idx < 0 || idx >= P.qs.length) return;
  dismissPracticeHint();
  saveCurrentAnswer();
  tickQCost();
  P.idx = idx;
  loadAnswerState();
  saveSession();
  renderPractice();
  $('#p-body').scrollTop = 0;
}
function attempted(a) {
  return !!(a?.confirmed || a?.text?.trim());
}
function requestFinishPractice() {
  const P = S.practice;
  if (!P.open || P.checking || examSubmitting) return;
  if (P.exam) return requestSubmitExam();
  pauseAutoNext();
  saveCurrentAnswer();
  const blank=P.qs.filter((q,i)=>!attempted(P.answers[i])).length;
  const drafts=P.qs.filter((q,i)=>hasWritingDraft(P.answers[i])).length;
  if (!blank && !drafts) return finishPractice();
  const selected = P.qs.filter((q,i)=>!P.answers[i]?.confirmed && hasSel(P.answers[i]?.selected)).length;
  sheet(`<div class="sheet-head"><b>现在要结束吗？</b><button class="sheet-close" aria-label="返回练习">✕</button></div>
    <p class="end-status">${blank?'还有 '+blank+' 题未作答'+(selected?'（含 '+selected+' 题未确认）':''):'已写完本组作答'}</p>
    <p class="card-sub">结束后关闭本轮续答入口。${drafts?drafts+' 份未批改草稿会保留在「回顾」。':''}${blank===P.qs.length?'本轮没有可计分作答。':'未判分的题不计入正确率。'}</p>
    <div class="end-actions">
      <button class="btn btn-primary btn-block" data-act="close-sheet">继续作答</button>
      <button class="btn btn-ghost btn-block" data-act="finish-save">保存后退出</button>
      <button class="btn btn-block end-confirm" data-act="finish-confirm">${drafts?'结束并保留草稿':'确认结束本轮'}</button>
    </div>`);
}
function nextQuestion() {
  const P = S.practice;
  if (P.idx < P.qs.length - 1) return moveToQuestion(P.idx + 1);
  return requestFinishPractice();
}
function prevQuestion() {
  if (S.practice.idx === 0) return practiceHint('已经是第一题');
  moveToQuestion(S.practice.idx - 1);
}
function noScoreSummary(P, drafts) {
  const written=P.qs.filter((q,i)=>P.answers[i]?.text?.trim()).length;
  const checked=P.qs.some((q,i)=>P.answers[i]?.confirmed);
  const title=written?'已写 '+written+' 题':checked?'暂无评分':S.settings.recite?'本轮背题结束':'本轮未作答';
  return `<div class="round-hero round-unscored"><b>${title}</b><p class="card-sub">没有可计分的客观题，本轮不计算正确率。</p></div>
    ${drafts?`<p class="draft-stored">${drafts} 份草稿已保存，可在「回顾」继续写作。</p>`:''}`;
}
function refreshAfterResult() {
  // 刷新背后的进度，不销毁刚展示的成绩单或切换用户随后打开的页面。
  if (S.tab==='home' || S.tab==='review') refreshView();
  loadHome().then(()=>{
    if (!S.practice.open && S.tab==='home') refreshView();
  }).catch(()=>{});
}
async function finishPractice() {
  const P = S.practice;
  if (!P.open || P.exam || P.checking) return;
  pauseAutoNext();
  saveCurrentAnswer();
  tickQCost();
  let drafts;
  try { drafts=archiveWriting(P); }
  catch { toast('草稿未能保存，练习仍保留。请检查本机空间后重试。',3500); return; }
  if (!(drafts && P.kind==='writing') && !clearSession()) return;
  const group=P.qs;
  P.tasks?.cancelAll(); P.open = false; resumeWeeklyBackup(); clearInterval(P.timer); $('#practice').hidden = true;
  await attachKeypoints(group);
  if (P.qs!==group) return;
  feedEngine(P);
  const answers = Object.values(P.answers || {});
  const answered = answers.filter((a) => a.confirmed && a.feedback?.ok != null).length;
  const right = answers.filter((a) => a.feedback && a.feedback.ok).length;
  P.lastWrongIds = P.qs.filter((q, i) => P.answers[i]?.feedback?.ok === false).map((q) => q.id);
  try { await refreshStats(); } catch { /* ignore */ }
  const due = dueIds().length;
  const remain = dailyRemaining();
  const daily = P.kind === 'review' || P.kind === 'new';
  const rate = answered ? Math.round((right / answered) * 100) : 0;
  if (P.qs!==group) return;
  const prevRate = Number(localStorage.getItem('sg_last_round_rate') ?? NaN);
  const delta = Number.isFinite(prevRate) && answered ? rate - prevRate : null;
  if (answered) {
    try { localStorage.setItem('sg_last_round_rate', String(rate)); } catch { /* 统计附注不影响已保存的作答 */ }
  }
  const ins = roundInsight(P);
  const kpInfo = P.kp && answered ? kpRecord(P.kp, answered, right, P.subject) : null;
  const usedSec = Math.round(P.elapsed || 0);
  let extra = '';
  if (daily && answered && due === 0 && remain > 0) {
    extra = `<button class="btn btn-primary btn-block" data-act="daily-next" style="margin-top:8px">继续今日新题 · 还差 ${remain} 题</button>`;
  } else if (daily && answered && due === 0 && remain === 0) {
    extra = `<div class="task-foot" style="justify-content:center;margin:2px 0 12px;color:var(--green)">今日任务完成 ✓</div>`;
  }
  if (P.lastWrongIds.length) {
    extra += `<button class="btn btn-primary btn-block" data-act="retry-wrong" style="margin-top:8px">错题再练（${P.lastWrongIds.length} 题）</button>`;
  }
  const report=answered ? `<div class="round-hero"><div class="rbig">${rate}<i>%</i></div><div class="rlab">这一轮正确率</div>${delta == null ? '' : delta > 0 ? `<div class="rup">比上一轮高 ${delta}%</div>` : delta < 0 ? `<div class="rup flat">比上一轮低 ${-delta}%</div>` : `<div class="rup flat">和上一轮持平</div>`}<div class="round-kv"><div><b>${answered}</b><span>做题</span></div><div><b>${right}</b><span>答对</span></div><div><b>${answered - right}</b><span>答错</span></div></div><div class="card-sub" style="margin-top:12px">用时 ${fmtTime(usedSec)} · 平均每题 ${answered ? fmtTime(Math.round(usedSec / answered)) : '—'}</div></div>${kpHtml(kpInfo)}<div class="round-insight"><div class="h">这一轮最该记住的一点</div><div class="t">${ins.text}</div></div>${ins.rows.length ? `<div class="round-next">${ins.rows.map((r) => `<div class="row"><i></i><span><b>${esc(r.name)}</b> 错了 ${r.n} 道</span><em data-act="weak" data-name="${esc(r.name)}">去练 ›</em></div>`).join('')}</div>` : ''}${drafts?`<p class="draft-stored">${drafts} 份草稿已保存，可在「回顾」继续写作。</p>`:''}` : noScoreSummary(P,drafts);
  sheet(`<div class="sheet-head"><b>本轮完成</b><button class="sheet-close">✕</button></div>${report}${extra}<button class="btn ${extra ? 'btn-ghost' : 'btn-primary'} btn-block" data-act="finish-home" style="margin-top:${extra ? '8px' : '0'}">回到首页</button>`);
  refreshAfterResult();
}
async function openQuestionById(id,title,paperId) {
  try {
    const q=await api('/api/question?id='+encodeURIComponent(id)+(paperId?'&paperId='+encodeURIComponent(paperId):''));
    if(q?.blocked){
      sheet('<div class="sheet-head"><b>已停用 · 仅回看</b><button class="sheet-close">✕</button></div>'+
        renderQuestionBlock(q,grading.checkAnswer(q,[]))+'<p>本题已停用，不参与新练习。</p>');
      return;
    }
    if (!q || q.id == null) { toast('题目不存在'); return; }
    startPractice([q], title || '单题重做', q.subject || '', 'lookup');
  } catch (e) { toast(e.message); }
}

// 顶部返回按钮和 Android 系统返回键共用同一套保存规则。
function leavePractice() {
  pauseAutoNext();
  const P = S.practice;
  if (P.checking) { P.leaveAfterCheck=true; return true; }
  saveCurrentAnswer();
  tickQCost();
  if (!saveSession()) return true;
  P.tasks?.cancelAll(); P.open = false; resumeWeeklyBackup();
  clearInterval(P.timer);
  const el = $('#practice');
  if (el) el.hidden = true;
  if (S.tab === 'home') {
    refreshView();
    // 从同一份做题记录重算当日去重和七日统计，重做同一题不能直接 +1。
    if (P.results.length) refreshStats().then(updated=>{
      if (updated && S.tab==='home' && !S.practice.open) refreshView();
    });
  } else if (S.tab==='review' && ['lookup','writing'].includes(P.kind)) {
    refreshView();
    if (S.review.tab==='notes') loadReview('notes',true);
  }
  if (P.kind === 'writing') { practiceHint('草稿已保存，可在「回顾」继续'); return true; }
  if (P.kind === 'lookup') {
    if (hasLookupWork(P)) practiceHint('单题已保存，可在「回顾」继续');
  } else practiceHint(P.exam ? '已保存，限时考试继续计时' : '已保存，可在首页继续');
  return true;
}

/* ---------- 事件 ---------- */
document.addEventListener('click', (e) => {
  const jumpPart=e.target.closest('[data-material-part]');
  if (jumpPart) { pauseAutoNext(); materials.jump(jumpPart); return; }
  const reloadMaterial=e.target.closest('[data-reload-material]');
  if (reloadMaterial) { materials.hydrate(reloadMaterial.closest('[data-material-paper]')); return; }
  const materialToggle = e.target.closest('[data-material-toggle]');
  if (materialToggle) {
    expandMaterial(materialToggle,materialToggle.getAttribute('aria-expanded')!=='true');
    return;
  }
  if (examSubmitting) return;
  // 按考点练的分组标题：只展开/收起，不进练习
  const kpGroup = e.target.closest('[data-toggle-kp]');
  if (kpGroup) {
    const name = kpGroup.getAttribute('data-toggle-kp');
    S.lib.openKpGroups = S.lib.openKpGroups || {};
    S.lib.openKpGroups[name] = S.lib.openKpGroups[name] === false;
    go('library');
    return;
  }
  // 考点行：直接开练
  const kpEl = e.target.closest('[data-kp]');
  if (kpEl) {
    const kpName = kpEl.getAttribute('data-kp');
    if (kpName) {
      const subj = S.lib.subject;
      startPracticeByUrl('/api/practice?subject=' + encodeURIComponent(subj) + '&keypoint=' + encodeURIComponent(kpName) + '&n=15' + libraryScope(), '考点 · ' + kpName, subj, 'keypoint', kpName);
      return;
    }
  }
  const tab = e.target.closest('#tabbar .tab');
  if (tab) {
    const t = tab.dataset.tab;
    S.userNav = Date.now();   // 告诉 boot：用户已经自己导航了，别再把他拉回首页
    if (t === 'library') {
      const valid = visibleSubjects().some((s) => s.subjectName === S.lib.subject);
      if (!valid || !S.lib.chapters.length || S.lib.view !== 'subjects') { openLibrary(valid ? S.lib.subject : undefined); return; }
      go(t); return;
    }
    if (t === 'me' || t === 'review' || t === 'home') {
      // 点底部 tab 是「回到这个栏目」，不是「回到上次那一页」：
      // 之前从首页点进学习报告，返回后再点「我的」，还停在报告页 —— 很别扭。
      if (t === 'me') S.meView = 'main';
      refreshStats().then(() => { go(t); if (t === 'review') loadReview(S.review.tab); }).catch(() => go(t));
      return;
    }
    go(t); return;
  }
  const pf = e.target.closest('[data-pf]');
  if (pf) { S.lib.filter[pf.dataset.pf] = pf.dataset.val; S.lib.show = 80; $('#view').innerHTML = renderPapers({ host: S.examPapers ? 'exam' : 'library' }); return; }
  const pfs = e.target.closest('[data-pf-subject]');
  if (pfs) { S.lib.subject = pfs.dataset.pfSubject; loadPapers({ host: S.examPapers ? 'exam' : 'library' }); return; }
  const scopeButton=e.target.closest('[data-lib-scope]');
  if(scopeButton){
    S.lib.allYears=scopeButton.dataset.libScope==='all';
    if(S.lib.view==='keypoints')openKeypoints();else openLibrary();
    return;
  }
  const libSub = e.target.closest('[data-lib-subject]');
  if (libSub) {
    // 换科目时把展开状态清掉，避免上一科展开的模块名在这一科残留
    S.lib.openGroups = {};
    openLibrary(libSub.dataset.libSubject);
    return;
  }
  const kpSub = e.target.closest('[data-kp-subject]');
  if (kpSub) { openKeypoints(kpSub.dataset.kpSubject); return; }
  const rt = e.target.closest('[data-review-tab]');
  if (rt) { S.review.chapter = ''; loadReview(rt.dataset.reviewTab); return; }
  const rc = e.target.closest('[data-act="review-chap"]');
  if (rc) { S.review.chapter = rc.dataset.c || ''; refreshView(); return; }
  const df = e.target.closest('[data-drop-fixed]');
  if (df) {
    S.settings.dropFixed = S.settings.dropFixed === false;
    saveSettings();
    if (S.tab === 'review') loadReview('wrong', true); else refreshView();
    practiceHint(S.settings.dropFixed ? '做对的题会自动移出错题本' : '做对的题保留在错题本，累计 3 天做对才移除');
    return;
  }
  if (e.target.closest('#p-card-btn')) { openAnswerCard(); return; }
  const jump = e.target.closest('[data-jump]');
  if (jump) {
    closeSheet();
    moveToQuestion(Number(jump.dataset.jump));
    return;
  }
  const opt = e.target.closest('[data-opt]');
  if (opt) {
    const P2 = S.practice;
    const idx = Number(opt.dataset.opt);
    if (P2.checking || P2.confirmed || examSubmitting) return;
    if (isMultiOf(currentQ())) {
      // 多选题：点一下加进去，再点一下取消，不自动判分（判分要整组对比）
      const cur = selArr(P2.selected).slice();
      const at = cur.indexOf(idx);
      if (at >= 0) cur.splice(at, 1); else cur.push(idx);
      cur.sort((a, b) => a - b);
      P2.selected = cur;
      saveCurrentAnswer(); saveSession(); renderPractice();
      return;
    }
    P2.selected = idx;
    saveCurrentAnswer(); saveSession(); renderPractice();
    // 练习模式默认点选项即判定（少点一次），考试模式必须留到交卷
    if (!P2.exam && !P2.confirmed && S.settings.instant) confirmAnswer();
    return;
  }
  if (e.target.closest('#p-flag-btn') || e.target.closest('[data-flag]')) {
    const P2 = S.practice;
    if (!P2.flagged) P2.flagged = {};
    P2.flagged[P2.idx] = !P2.flagged[P2.idx];
    saveCurrentAnswer(); saveSession(); renderPractice();
    practiceHint(P2.flagged[P2.idx] ? '已标记待定，答题卡里会标黄' : '已取消待定');
    return;
  }
  const fsBtn = e.target.closest('button[data-fs]');   // 必须限定 button：<html data-fs="m"> 也带这个属性，否则任何点击都会命中
  if (fsBtn) {
    applyFontSize(fsBtn.dataset.fs);
    for(const b of $$('button[data-fs]')){
      const active=b.dataset.fs===fsBtn.dataset.fs;
      b.classList.toggle('active',active);
      b.setAttribute('aria-pressed',String(active));
    }
    return;
  }
  const preference=e.target.closest('.setting-row');
  if (preference && !preference.disabled) {
    const card=preference.closest('.preference-card');
    const at=[...card.querySelectorAll('.setting-row')].indexOf(preference);
    const notice=preferences.change(preference,S.settings);
    saveSettings();
    card.innerHTML=preferences.rows(S.settings);
    card.querySelectorAll('.setting-row')[at]?.focus({preventScroll:true});
    practiceHint(notice);
    return;
  }
  const libMode = e.target.closest('[data-lib-mode]');
  if (libMode) {
    const want = libMode.dataset.libMode === 'recite';
    if (S.settings.recite !== want) { S.settings.recite = want; saveSettings(); }
    go('library');
    practiceHint(want ? '背题模式：进入练习直接看答案和解析' : '做题模式：先选答案再对答案');
    return;
  }
  if (e.target.closest('[data-confirm]')) { confirmAnswer(); return; }
  if (e.target.closest('[data-next]')) { nextQuestion(); return; }
  if (e.target.closest('[data-prev]')) { prevQuestion(); return; }
  if (e.target.closest('[data-show-answer]')) {
    const q = currentQ();
    sheet(`<div class="sheet-head"><b>参考答案</b><button class="sheet-close">✕</button></div><div class="ai-out">${esc(materialText(q.analysis) || '暂无参考答案')}</div>`);
    return;
  }
  if (e.target.closest('#p-close')) return leavePractice();
  const th = e.target.closest('[data-theme-set]');
  if (th) { applyTheme(th.dataset.themeSet); return; }
  const sm = e.target.closest('[data-smart]');
  if (sm) {
    const key = sm.dataset.smart;
    const val = sm.dataset.val;
    if (key === 'count') S.smart.count = Number(val) || 20;
    else if (key === 'types') S.smart.types = val.split(',').map(Number).filter((n) => n > 0);
    else S.smart[key] = val;
    openSmartPaper();
    return;
  }
  const act = e.target.closest('[data-act]');
  if (!act) return;
  const a = act.dataset.act;
  if (S.practice.open && act.closest('#practice')) pauseAutoNext();
  // 打开二级页面之前，先记住「从哪来」，返回才能回到正确的地方
  if (NAV_DOWN.has(a)) rememberFrom();
  if (a === 'subject') { openLibrary(act.dataset.name); return; }
  if (a === 'review-library') { openLibrary(); return; }
  if (a === 'lib-retry') { openLibrary(S.lib.subject); return; }
  if (a === 'back-library') { goBackSmart('library'); return; }
  if (a === 'search') { openSearch(); return; }
  if (a === 'keypoints') { openKeypoints(); return; }
  if (a === 'search-run') { runSearch(); return; }
  if (a === 'search-scope') { S.search.scope = act.dataset.v || 'all'; updateSearchFilters(); return; }
  if (a === 'search-year') {
    const v = String(act.dataset.v || '');
    S.search.year = S.search.year === v ? '' : v;
    updateSearchFilters();
    return;
  }
  if (a === 'search-open') { openQuestionById(act.dataset.id, '搜索结果'); return; }
  if (a === 'back-subject') {
    // 从考试 tab 进来的整卷列表，返回要回考试首页，而不是掉到题库里去
    if (S.examPapers) { S.examPapers = false; go('exam'); return; }
    goBackSmart('library'); return;
  }
  if (a === 'custom-drill') { openCustomDrill(); return; }
  if (a === 'cd-set') {
    const k = act.dataset.k; const v = act.dataset.v;
    S.cd = S.cd || {};
    S.cd[k] = (k === 'n' || k === 'year') ? Number(v) : v;
    openCustomDrill(true);
    return;
  }
  if (a === 'cd-start') { startCustomDrill(); return; }
  if (a === 'back-exam') {
    S.examPapers = false;
    const from = S.examFrom; S.examFrom = null;
    go(from === 'home' ? 'home' : 'exam'); return;
  }
  if (a === 'papers') { loadPapers({ host: S.tab === 'exam' ? 'exam' : 'library' }); return; }
  if (a === 'papers-entry') { loadPapers({ host: S.tab === 'exam' ? 'exam' : 'library' }); return; }
  if (a === 'exam-papers') { openExamPapers(); return; }
  if (a === 'write-one') { startWriting(act.dataset.subject || dailySubject()); return; }
  if (a === 'writing-papers') {
    closeSheet();
    S.lib.subject=act.dataset.subject || dailySubject();
    S.examResult=null; S.planView=false; S.diagResult=null;
    loadPapers({host:S.tab==='library'?'library':'exam'});
    return;
  }
  if (a==='collection') {browseCollection(Number(act.dataset.id));return;}
  if (a==='collection-step') {
    const current=S.lib.collection;
    const back=act.dataset.back==='1';
    if(current) browseCollection(current.page.id,back ? current.previous[current.previous.length-1] : current.page.nextOffset,
      back ? current.previous.slice(0,-1) : [...current.previous,current.offset]);
    return;
  }
  if(a==='collection-start') {
    const state=S.lib.collection;
    if(!state?.page?.questions?.length){toast('当前分组没有可练题目');return;}
    closeSheet();
    startPractice(state.page.questions,state.page.name+' · 第 '+(state.previous.length+1)+' 组',state.page.subjectName,'collection');
    return;
  }
  if (a === 'more-papers') { S.lib.show += 80; $('#view').innerHTML = renderPapers({ host: S.examPapers ? 'exam' : 'library' }); return; }
    if (a === 'paper') {
      const pid = act.dataset.id;
      const pname = act.dataset.name || '';
      if (writingSubject(S.lib.subject)) {
        sheet(`<div class="sheet-head"><b>${esc(pname||'材料原卷')}</b><button class="sheet-close" aria-label="关闭">✕</button></div>
          <p class="card-sub">主观题不自动计分。可以不计时练习，也可以限时自测，作答草稿会保留在「回顾」。</p>
          <button class="btn btn-primary btn-block pending-back" data-act="paper-practice" data-id="${esc(pid)}">按卷练习</button>
          <button class="btn btn-ghost btn-block" data-act="paper-exam" data-id="${esc(pid)}" data-name="${esc(pname)}">限时自测</button>`);
        return;
      }
      sheet(`<div class="sheet-head"><b>${esc(pname || '这份卷子')}</b><button class="sheet-close">✕</button></div>
        <div class="card-sub" style="margin:0 0 14px">整卷模考会按真题时长计时，交卷后出成绩单和逐题解析。</div>
        <button class="btn btn-primary btn-block" data-act="paper-exam" data-id="${esc(pid)}" data-name="${esc(pname)}">整卷模考</button>
        <button class="btn btn-ghost btn-block" style="margin-top:8px" data-act="paper-practice" data-id="${esc(pid)}" data-name="${esc(pname)}">当练习做（不计时，边做边看解析）</button>`);
      return;
    }
    if (a === 'paper-exam') { closeSheet(); startPaperExam(act.dataset.id, act.dataset.name, S.lib.subject); return; }
    if (a === 'paper-practice') {
      closeSheet();
      api(`/api/papers/${act.dataset.id}`).then(p=>p.questions?.length && p.kind!=='collection' ? startPractice(p.questions,p.name,p.subjectName,writingSubject(p.subjectName)?'composition':'') : toast('这份卷子暂无可练题目')).catch((err) => toast(err.message));
      return;
    }
    if (a === 'exam-history') { openExamHistory(); return; }
    if (a === 'hist-detail') { openHistDetail(Number(act.dataset.ts)); return; }
  if (a === 'exam-trend') { openExamTrend(); return; }
  if (a === 'keypoints') { openKeypoints(); return; }
  if (a === 'leaf') {
    const kp = act.dataset.kp;
    startPracticeByUrl(`/api/practice?subject=${encodeURIComponent(S.lib.subject)}&keypoint=${encodeURIComponent(kp)}&n=15&mock=0&year=10&difficulty=random`, kp, S.lib.subject);
    return;
  }
  if (a === 'group') {
    // 点行 → 练这个模块；点行首的小三角 → 只展开/收起二级，不跳去做题
    const subCaret = e.target.closest('[data-toggle-sub]');
    if (subCaret) {
      const key = subCaret.dataset.toggleSub;
      S.lib.openSubs = S.lib.openSubs || {};
      S.lib.openSubs[key] = !S.lib.openSubs[key];
      go('library');
      return;
    }
    const caret = e.target.closest('[data-toggle-group]');
    if (caret) {
      const name = caret.dataset.toggleGroup;
      S.lib.openGroups = S.lib.openGroups || {};
      S.lib.openGroups[name] = !S.lib.openGroups[name];
      go('library');
      return;
    }
    startPracticeByUrl(`/api/practice?subject=${encodeURIComponent(S.lib.subject)}&group=${encodeURIComponent(act.dataset.group)}&sub=${encodeURIComponent(act.dataset.sub)}&n=15${libraryScope()}&difficulty=random`, act.dataset.group, S.lib.subject); return;
  }
  if (a === 'subject-random' || a === 'library-random') { startPracticeByUrl(`/api/practice?subject=${encodeURIComponent(S.lib.subject)}&n=20&mock=0&year=10&difficulty=random`, '随机 20 题', S.lib.subject); return; }
  if (a === 'library-exam') { startExam(10, '随堂测', S.lib.subject, true); return; }
  // 首页那张「模考」卡：直接落到考试 tab 的整卷列表，不再先停在 tab 顶
  if (a === 'exam-hub') { S.examFrom = 'home'; openExamPapers(); return; }
  if (a === 'review-train' || a === 'wrong-train') { reviewTrain(a==='wrong-train'||S.tab==='review'); return; }
  if (a === 'open-q') { openQuestionById(act.dataset.id,null,act.dataset.paper); return; }
  if (a === 'exam') { startExam(Number(act.dataset.n) || 20, '模拟考试','',true); return; }
  if (a === 'continue' || a === 'resume-session' || a === 'resume-other') {
    resumeSession(SESSION_KEY,act.dataset.session); return;
  }
  if (a === 'another-practice') { askAnotherPractice(); return; }
  if (a === 'keep-and-start') {
    closeSheet();
    if (onlyWriting() || dailyRemaining()>0 || dueIds().length) startDailyTask();
    else startExtraPractice();
    return;
  }
  if (a === 'resume-lookup') { resumeSession(LOOKUP_KEY); return; }
  if (a === 'resume-writing') { resumeSession(WRITING_KEY,act.dataset.session); return; }
  if (a === 'plan') { S.planView = true; go('exam'); return; }
  if (a === 'plan-back') { S.planView = false; goBackSmart('exam'); return; }
  if (a === 'plan-gen') { buildPlan(); S.planView = true; go('exam'); return; }
  if (a === 'plan-practice') { startDailyTask(); return; }
  if (a === 'daily-task') { startDailyTask(); return; }
  if (a === 'daily-new') { startNewDaily(); return; }
  if (a === 'daily-next') { closeSheet(); startNewDaily(); return; }
  if (a === 'exam-submit') { closeSheet(); requestSubmitExam(); return; }
  if (a === 'exam-submit-confirm') { closeSheet(); submitExam(); return; }
  if (a === 'exam-review') { closeSheet(); S.tab = 'exam'; go('exam'); return; }
  if (a === 'review-filter') { reviewFilter = act.dataset.f || 'all'; go('exam'); return; }
  if (a === 'review-kp') {
    const ch = act.dataset.chapter || '';
    const subj = (S.examResult && S.examResult.subject) || S.lib.subject;
    closeSheet();
    startPracticeByUrl(`/api/practice?subject=${encodeURIComponent(subj)}&chapter=${encodeURIComponent(ch)}&n=10&mock=0&year=10&difficulty=balanced`, '考点 · ' + ch, subj, 'random');
    return;
  }
  if (a === 'exam-result-back') { S.examResult = null; goBackSmart('exam'); return; }
  if (a === 'extra-practice') { startExtraPractice(); return; }
  if (a === 'plan-reset') { S.plan = null; localStorage.removeItem('sg_plan_v1'); go('exam'); return; }
  if (a === 'try-settings') { preferences.trySettings(S.settings,sheet,closeSheet);return; }
  if (a === 'setup-study' || (a==='profile' && S.browsing)) { openOnboarding(); return; }
  if (a === 'profile') { S._draft = { ...S.profile }; openProfile(); return; }
  if (a === 'ai-explain') { aiExplain(); return; }
  if (a === 'ai-send') { sendAiFollowup(); return; }
  if (a === 'fav-toggle') {
    const q = currentQ();
    if (!q) return;
    const id = String(q.id);
    if (!S.favIds) S.favIds = new Set();
    const faved = S.favIds.has(id);
    api('/api/favorites', {
      method: faved ? 'DELETE' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: q.id, subject: q.subject || S.practice.subject, chapter: q.chapter }),
    })
      .then(() => {
        if (faved) S.favIds.delete(id); else S.favIds.add(id);
        practiceHint(faved ? '已取消收藏' : '已收藏，在「回顾 → 收藏」里能找到');
        renderPractice();
      })
      .catch((err) => toast(err.message));
    return;
  }
  if (a === 'note-edit') { openNoteEditor(); return; }
  if (a === 'lab-open') { if (window.__LAB_OPEN__) window.__LAB_OPEN__(); else toast('这个版本没带实验室'); return; }
  if (a === 'note-search') { openNoteSearch(); return; }
  if (a === 'similar') {
    const q = currentQ();
    const chapter = q?.chapter;
    const subject = S.practice.subject || q?.subject || dailySubject();
    if (!chapter) { toast('这道题没有章节信息'); return; }
    closeSheet();
    startPracticeByUrl(`/api/practice?subject=${encodeURIComponent(subject)}&chapter=${encodeURIComponent(chapter)}&n=3&mock=0&year=10&difficulty=balanced`, `同考点 · ${chapter}`, subject, 'similar');
    return;
  }
  if (a === 'correction') { openCorrection(); return; }
  if (a === 'ai-grade') { aiGrade(); return; }
  if (a === 'essay-open') { openEssayDetail(act.dataset.id); return; }
  if (a === 'show-answer') {
    const q = currentQ();
    sheet(`<div class="sheet-head"><b>参考答案</b><button class="sheet-close">✕</button></div><div class="ai-out">${esc(materialText(q?.analysis) || '暂无参考答案')}</div>`);
    return;
  }
  if (a === 'correction-drafts') { feedback.list();return; }
  if (a === 'retry-wrong') {
    const result = S.tab === 'exam' && S.examResult;
    const items = result?.items?.filter(({a}) => a?.feedback?.ok === false || (!a?.feedback && !a?.lost && !hasSel(a?.selected)));
    const ids = items ? items.map(it=>it.q.id) : S.practice.lastWrongIds || [];
    const papers = items ? items.map(it=>it.q.paperId) : ids.map(id=>S.practice.qs.find(q=>q.id===id)?.paperId);
    if (!ids.length) return;
    closeSheet();
    if (!items && S.practice.kind === 'lookup' && ids.length === 1) {
      openQuestionById(ids[0], '错题再练', papers[0]);
      return;
    }
    (async () => {
      const qs = await fetchQuestions(ids,papers);
      if (qs.length) startPractice(qs, '错题再练', qs[0].subject || S.practice.subject, 'wrong');
      else toast('错题加载失败');
    })();
    return;
  }
  if (a === 'finish-home') { go('home'); window.scrollTo(0,0); return; }
  if (a === 'finish-practice') { requestFinishPractice(); return; }
  if (a === 'material-next') { skipMissingMaterial(act); return; }
  if (a === 'finish-save') { closeSheet(); leavePractice(); return; }
  if (a === 'finish-confirm') { closeSheet(); finishPractice(); return; }
  if (a === 'close-sheet') { closeSheet(); return; }
  if (a === 'stats') { S.meHist = S.meHist || []; S.meHist.push(S.meView || 'main'); S.meView = 'stats'; go('me'); return; }
  if (a === 'stats-scope') {
    const d = Number(act.dataset.days || 0);
    S.statsDays = d;
    const request=++statsRequest;
    api('/api/records/stats' + (d ? `?days=${d}` : '')).then(x=>{
      if (request!==statsRequest) return;
      S.stats=x;
      if (S.tab==='me' && S.meView==='stats') refreshView();
    }).catch(e=>toast(e.message));
    return;
  }
  if (a === 'ai-review') { runAiReview(!!act.dataset.force); return; }
  if (a === 'ai-drill') { runAiDrill(act.dataset.target || '', Number(act.dataset.n || 15), act.dataset.diff || 'balanced'); return; }
  if (a === 'report') { S.meHist = S.meHist || []; S.meHist.push(S.meView || 'main'); S.meView = 'report'; go('me'); api('/api/records/stats?days=14').then((x) => { S.stats14 = x; if (S.meView === 'report') go('me'); }).catch(() => {}); api('/api/records/weekly').then((x) => { S.weekly = x; if (S.meView === 'report') go('me'); }).catch(() => {}); return; }
  if (a === 'backup') { S.meHist = S.meHist || []; S.meHist.push(S.meView || 'main'); S.meView = 'backup'; go('me'); return; }
  if (a === 'about') { sheet(`<div class="sheet-head"><b>关于上岸</b><button class="sheet-close">✕</button></div><div class="card-sub">上岸 v${APP_VERSION} · 本地离线题库<br>题库与解析来源：粉笔等公开整理，仅限个人学习使用，请勿传播或商用。<br>不提供公开商店分发。</div>`); return; }
  if (a === 'ai') { openAi(); return; }
  if (a === 'ai-guide') { maybeAiOnboard(act); return; }
  if (a === 'update') { checkUpdate('tiku'); return; }
  if (a === 'media-audit') { openMediaAudit(); return; }
  if (a === 'app-update') { checkUpdate('app'); return; }
  if (a === 'politics-refresh') { openPolitics(true); return; }
  if (a === 'ai-teach') { openAi(); go('me'); return; }
  if (a === 'upd-banner-go') { openUpdateChoice(); return; }
  if (a === 'upd-banner-close') {
    // 关掉就不再提这个版本，等下一版再说
    const muted = JSON.parse(localStorage.getItem('sg_update_mute') || '{}');
    muted.tiku = S.updateHint && S.updateHint.tiku;
    muted.app = S.updateHint && (S.updateHint.appKey || S.updateHint.app);
    localStorage.setItem('sg_update_mute', JSON.stringify(muted));
    go('home');
    return;
  }
  if (a === 'upd-do-tiku') { closeSheet(); checkUpdate('tiku'); return; }
  if (a === 'upd-do-app') { closeSheet(); checkUpdate('app'); return; }
  if (a === 'upd-later') {
    const muted = JSON.parse(localStorage.getItem('sg_update_mute') || '{}');
    muted.tiku = S.updateHint && S.updateHint.tiku;
    muted.app = S.updateHint && (S.updateHint.appKey || S.updateHint.app);
    localStorage.setItem('sg_update_mute', JSON.stringify(muted));
    closeSheet();
    go('home');
    return;
  }
  if (a === 'feishu') {
    // 私有飞书知识库：App 内打开（有原生桥时），否则退回系统浏览器
    if (!openInApp(EXTERNAL_LINKS.feishu, '备考资料库')) openExternal(EXTERNAL_LINKS.feishu);
    return;
  }
  if (a === 'politics') { openPolitics(); return; }
  if (a === 'politics-open') {
    const it = (S.politicsList || [])[Number(act.dataset.idx)];
    if (it) polMarkRead(it.id != null ? it.id : act.dataset.idx);
    openPoliticsDetail(Number(act.dataset.idx));
    return;
  }
  if (a === 'pol-filter') { S.polUnreadOnly = act.dataset.v === 'unread'; openPolitics(); return; }
    if (a === 'pol-opt') {
      const card = act.closest('.pol-q');
      if (!card || card.dataset.done === '1') return;
      const ans = String(card.dataset.ans || '');
      const pick = String(act.dataset.o || '');
      card.dataset.done = '1';
      card.querySelectorAll('.pol-opt').forEach((b) => {
        const k = String(b.dataset.o || '');
        b.disabled = true;
        if (k === ans) b.classList.add('right');
        else if (k === pick) b.classList.add('wrong');
        else b.classList.add('locked');
      });
      const fb = card.querySelector('.pol-fb');
      if (fb) fb.textContent = pick === ans ? '✓ 答对了' : '✗ 正确答案 ' + (ans || '—');
      // 记住选择，重开这篇文章时还显示
      const i = Number(act.dataset.idx);
      const art = (S.politicsList || [])[i];
      if (art) {
        S.polQuiz = S.polQuiz || {};
        S.polQuiz[art.id] = S.polQuiz[art.id] || {};
        S.polQuiz[art.id][act.dataset.q] = pick;
      }
      return;
    }
  if (a === 'me-back') {
    if (S.meHist && S.meHist.length) { S.meView = S.meHist.pop(); go('me'); return; }
    goBackSmart('me'); return;
  }
  if (a === 'ai-edit') { editAgent(act.dataset.id); return; }
  if (a === 'ai-toggle') {
    const id = act.dataset.id;
    const a2 = (S.agents || []).find((x) => String(x.id) === String(id));
    api(`/api/ai/agents/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: a2 && a2.enabled ? 0 : 1 }) })
      .then(() => openAi()).catch((e) => toast(e.message));
    return;
  }
  if (a === 'ai-save' || a === 'ai-test') {
    const id = act.dataset.id;
    (async () => {
      try {
        const box = $('#ai-extra');
        if (a === 'ai-test' && !box) {
          sheet(`<div class="sheet-head"><b>测试 ${esc((S.agents || []).find((x) => String(x.id) === String(id))?.name || 'AI')}</b><button class="sheet-close">✕</button></div><div id="ai-test-box"></div>`);
          await runAgentTest(id, $('#ai-test-box'));
          return;
        }
        const r = await saveAgentFields(id);
        if (a === 'ai-test' && box) {
          toast('已保存，正在测试…');
          await runAgentTest(id, box);
          return;
        }
        closeSheet();
        toast(r && r.promptChanged ? '已保存：prompt/skill 变化，解析缓存已清空' : '已保存');
        openAi();
      } catch (e) { toast(e.message); }
    })();
    return;
  }
  if (a === 'ai-clear-cache') {
    api('/api/ai/explain-cache', { method: 'DELETE' })
      .then((r) => toast(r && r.cleared > 0 ? `已清除 ${r.cleared} 条解析缓存` : '缓存本来就是空的'))
      .catch((e) => toast(e.message));
    return;
  }
  if (a === 'ai-models') {
    const box = $('#ai-extra');
    if (!box) return;
    const base = ($('#ai-base')?.value || '').trim();
    const key = ($('#ai-key')?.value || '').trim();
    box.innerHTML = '<div class="ai-loading"><span class="spinner ai-spinner"></span> 获取模型列表…</div>';
    fetchModelList(base, key).then((models) => {
      box.innerHTML = `<div class="card-sub">共 ${models.length} 个模型，点击选择后记得保存</div><div class="chips">${models.map((m) => `<button class="chip" data-model="${esc(m)}">${esc(m)}</button>`).join('')}</div>`;
    }).catch((e) => { box.innerHTML = `<div class="empty-state" style="color:var(--red)">${esc(e.message)}</div>`; });
    return;
  }
  if (a === 'ai-history') {
    const box = $('#ai-extra');
    if (!box) return;
    box.innerHTML = '<div class="spinner ai-spinner"></div>';
    api(`/api/ai/agents/${act.dataset.id}/history`).then((h) => {
      box.innerHTML = h && h.length ? h.map((x) => `<div class="ai-sec"><div class="ai-sec-title">${esc(x.saved_at || '')} · ${esc(x.note || '')}</div><div class="ai-sec-body">${aiRichText(String(x.system_prompt || '').slice(0, 300))}</div></div>`).join('') : '<div class="empty-state">暂无历史版本</div>';
    }).catch((e) => { box.innerHTML = `<div class="empty-state" style="color:var(--red)">${esc(e.message)}</div>`; });
    return;
  }
  if (a === 'ai-skill-builtin') { importBuiltinSkills(); return; }
  if (a === 'skills-toggle') {
    const on = S.settings.skills === false;   // 现在是关 → 点一下开
    S.settings.skills = on; saveSettings();
    if (on) { ensureBuiltinSkills(true).then((n) => toast(n ? `已装回内置技能（${n} 套）` : '内置技能已是最新')).catch(() => {}); }
    else toast('内置技能已关闭，已装的仍留在技能库里');
    act.classList.toggle('on', on);
    act.setAttribute('aria-pressed', String(on));
    return;
  }
  if (a === 'ai-skill-import') { openSkillImport(); return; }
  if (a === 'ai-skill-save') {
    const name = ($('#sk-name')?.value || '').trim();
    const text = ($('#sk-text')?.value || '').trim();
    if (!name || !text) { toast('技能名和内容不能为空'); return; }
    api('/api/skills', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, description: ($('#sk-desc')?.value || '').trim(), text, files: [{ path: 'SKILL.md', size: 0 }] }) })
      .then(() => { closeSheet(); toast('技能已保存'); openAi(); })
      .catch((e) => toast(e.message));
    return;
  }
  if (a === 'ai-skill-del') {
    const name = act.dataset.name;
    if (!name || !confirm(`删除技能「${name}」？`)) return;
    api('/api/skills/' + encodeURIComponent(name), { method: 'DELETE' })
      .then(() => { toast('已删除'); openAi(); })
      .catch((e) => toast(e.message));
    return;
  }
  const modelChip = e.target.closest('[data-model]');
  if (modelChip) {
    const input = $('#ai-model');
    if (input) input.value = modelChip.dataset.model;
    toast('已选择模型：' + modelChip.dataset.model);
    return;
  }
  if (a === 'weak') {
    const chapter = act.dataset.name;
    if (!chapter) { toast('先完成几道题，系统才能识别薄弱点'); return; }
    const subject = dailySubject();
    startPracticeByUrl(`/api/practice?subject=${encodeURIComponent(subject)}&chapters=${encodeURIComponent(chapter)}&n=15&mock=0&year=10&difficulty=random`, chapter, subject, 'weak');
    return;
  }
  if (a === 'smart-paper') { openSmartPaper(); return; }
  if (a === 'smart-start') { startSmartPaper(); return; }
  if (a === 'diag-start') { closeSheet(); startDiag(false); return; }
  if (a === 'ability-back') { S.examView = ''; go('exam'); return; }
  if (a === 'diag-view') {
    const ready = abilityReady();
    if (ready.ready) { S.examView = 'ability'; go('exam'); return; }
    S.diagResult = null;
    {
      // 样本不够：说清楚差在哪，给一个「去做首测」的按钮，绝不偷偷开考。
      sheet(`<div class="sheet-head"><b>能力画像</b><button class="sheet-close">✕</button></div>
        <div class="card-sub" style="margin-bottom:10px">样本还不够（现在 ${ready.total} 道、覆盖 ${ready.mods} 个模块，至少 20 道且 3 个模块）。要么再刷几道，要么做一次首次测评，一次性把六个模块都填上。</div>
        <div class="explain" style="margin-bottom:12px"><h4>测评是什么</h4><p>36 道题，六个模块各 6 道（2 易 3 中 1 难），大约 25 分钟。做完给你一张雷达图和「最该补的三个考点」，之后每日任务会按这个顺序给你推题。</p></div>
        <div class="card-sub" style="margin-bottom:10px">不做也能用：每日任务照样按你刷题的正确率挑题，只是没有这张图。</div>
        <button class="btn btn-primary btn-block" data-act="diag-start">现在做测评（36 题 · 约 25 分钟）</button>
        <button class="btn btn-ghost btn-block" data-act="close-sheet" style="margin-top:10px">先不做</button>`);
      return;
    }
  }
  if (a === 'diag-redo') { startDiag(false); return; }
  if (a === 'diag-close') { S.diagResult = null; go('exam'); return; }
  if (a === 'kp-practice') {
    const kp = act.dataset.kp;
    const subject = act.dataset.subject || S.lib.subject || dailySubject();
    if (!kp) return;
    startPracticeByUrl(`/api/practice?subject=${encodeURIComponent(subject)}&keypoint=${encodeURIComponent(kp)}&n=10&mock=0&year=10&difficulty=random`, kp, subject, 'kp');
    return;
  }
  if (a === 'kp-subject') {
    const subject = act.dataset.subject;
    if (!subject) return;
    S.lib.subject = subject;
    S.lib.kpSubject = (S.lib.kpSubjects || []).some((x) => x.subject === subject) ? subject : subject;
    openKeypoints(subject);
    return;
  }
});

// 地址改变时，未提交的密钥也不能跟到另一个服务商。
function clearPendingKey(selector) {
  const field = $(selector);
  if (!field || !field.value) return;
  field.value = '';
  toast('服务地址已改变，请重新填写对应的密钥');
}
document.addEventListener('input', ({target}) => {
  if (target.id === 'ob-date' && S.ob?.step === 2) {
    S.ob.draft.examDate = target.value;
    S.ob.draft.examName = S.ob.draft.examType+'备考';
    for (const button of $$('[data-ob-date]')) button.classList.remove('active');
  }
  if (target.id === 'ai-base') clearPendingKey('#ai-key');
  if (target.id === 'ai-ob-base' && S.aiOb) {
    S.aiOb.key = '';
    clearPendingKey('#ai-ob-key');
  }
});
document.addEventListener('change', (e) => {
  if (e.target && e.target.id === 'ai-base-preset') {
    const v = e.target.value;
    if (v && v !== '__custom__') {
      const input = $('#ai-base');
      if (input && input.value !== v) {
        clearPendingKey('#ai-key');
        input.value = v;
      }
    }
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target && e.target.id === 'search-input') {
    e.preventDefault();
    runSearch();
  }
  if (e.key === 'Enter' && e.target && e.target.id === 'ai-chat-input') {
    e.preventDefault();
    sendAiFollowup();
  }
});

/**
 * 清掉「题库里已经没有的题」的作答记录。
 * 题库每次更新都会删掉一批做不了的题（选项图丢失、材料缺失…），
 * 但作答记录只认 questionId —— 那些题删掉后，错题本里就成了永远点不开的僵尸，
 * 复习时挨个 404，以前只能靠「清空数据」解决。这里做两件事：
 *   1) 让带库的实现批量核对并删掉僵尸记录；
 *   2) 把复习队列（sg_review_v1）里指向这些题的条目也摘掉。
 */
/**
 * 列表里的题干摘要。
 * 有些题的题干里有公式图（分母、百分号、单位…都可能是图），纯文本 content 会把它们吞成空，
 * 列表里就变成「浓度为的盐水」这种看着像缺数的句子。这里把图留在原位打一个 ▢，
 * 至少让人知道「这儿有图」，而不是以为题目坏了。
 */
function snippetText(r) {
  const raw = materialText(r.contentHtml);
  if (raw && /<img/i.test(raw)) {
    return raw.replace(/<img[^>]*>/gi, ' ▢ ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  return materialText(r.content || r.note || '(无题干)').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

// 复习队列与错题展示各自保留。网络超时、换库、重复返回均不删除历史或复习计划。
async function reviewTrain(wrongOnly=false) {
  try {
    const chap=wrongOnly && S.tab==='review' ? S.review.chapter||'' : '';
    const path='/api/records/wrong?limit=500'+(chap?'&chapter='+encodeURIComponent(chap):'');
    const data=await api(path);
    const visible=(data.list||data||[]).filter(r=>r.available!==false);
    const byId=new Map(visible.map(row=>[String(row.questionId),row]));
    const queue=loadReviewState();
    const due=dueIds().filter(id=>!wrongOnly||byId.has(String(id)));
    const source=due.length ? due.map(id=>byId.get(String(id))||{questionId:id,paperId:queue[id]?.paperId}) : visible;
    if(!source.length){ toast(chap?'当前模块暂无可复练的错题':'暂无可复练的错题，原作答记录已保留');return; }
    const qs=[],seen=new Set();
    for(const item of source.slice(0,45)) {
      if(qs.length>=REVIEW_BATCH) break;
      try {
        const q=await api('/api/question?id='+encodeURIComponent(item.questionId)+(item.paperId?'&paperId='+item.paperId:''));
        if (q && !q.blocked && String(q.id)===String(item.questionId) && !seen.has(q.id)) {seen.add(q.id);qs.push(q);}
      }catch{ /* 仅跳过本轮，保留全部记录 */ }
    }
    if(!qs.length){toast('暂时无法载入题目，请重试。原记录已保留');return;}
    startPractice(qs,chap?'复习 · '+chap:(due.length?'今日复习':'错题训练'),qs[0].subject||'','review');
  } catch (e) { toast(e.message); }
}
function startExtraPractice() {
  if (onlyWriting()) return startWriting();
  const subject = dailySubject();
  startPracticeByUrl(`/api/practice?subject=${encodeURIComponent(subject)}&n=10&mock=0&year=10&difficulty=random`, '加练 10 题', subject, 'random');
}
async function startNewDaily() {
  if (onlyWriting()) return startWriting();
  const n = Math.min(dailyRemaining(), 30);   // 首页写「还剩 N 道」，这里就抽 N 道（单次上限 30）
  if (n <= 0) { toast('今日任务已完成'); return; }
  const list = await buildNewQuestions(n);
  if (!list.length) { toast('暂无题目'); return; }
  startPractice(list, `今日新题 · ${list.length} 题`, list[0].subject || dailySubject(), 'new');
}
/**
 * 每日任务里给「复习」留多少额度：
 * 复习最多占目标的 40%、且不超过 10 道。原来的做法是「有到期题就只做复习，
 * 没有才做新题」，等于两件事互相挤——到期一多，新题就永远排不上，
 * 到期少的时候又完全不复习。这里改成同一次任务里按额度混排。
 */
function reviewQuota() {
  const due = dueIds().length;
  const goal = dailyGoal();
  // 每天最多拿 40% 的额度去复习，但积压多的时候要跟着涨：
  // 原来写死上限 10，错题攒到 60 道还是「复习 10 道」，看起来像数字没更新
  const base = Math.round(goal * 0.4);
  const cap = Math.max(10, Math.round(due * 0.5));
  return Math.max(0, Math.min(due, Math.max(base, cap), Math.round(goal * 0.8)));
}
/** 按考试组合配额抽新题（客观题），返回题目数组 */
async function buildNewQuestions(n) {
  // 按考试组合分配额：浙江统考 = 职测 60% + 综应 40%，不会因为公基题多就全推公基
  const plan = quotaFor(n, true);
  const qs = [];
  const seen = new Set();
  let short = [];
  const focus = [];
  for (const p of plan) {
    let hit = 0;
    // 先补最弱的考点：70% 的新题从「你在这正确率最低」的考点里抽，
    // 剩下的随机补齐——全按弱项抽会偏科，考场上一科崩了照样过不了。
    const weak = weakKpList(p.subject).slice(0, 3);
    const wantKp = weak.length ? Math.round(p.n * 0.7) : 0;
    for (const w of weak) {
      if (hit >= wantKp) break;
      const take = Math.max(2, Math.ceil(wantKp / Math.min(weak.length, 3)));
      const band = diffBandForKp(p.subject, w.name, w.rate);
      // 实验版（0.7）：同一个难度档里再挑「最接近目标难度」的那几道。
      // 档位是粗的（易 1–4 / 中 5–6 / 难 7–9），档内随机等于把 1 分题和 4 分题当一样；
      // 这里多取 4 倍池子，按 |estimated - 目标| 排序，并用随机抖动保证每天不完全一样。
      const labTune = !!(window.__ENGINE_ON__ && window.__ENGINE2__ && w.src === 'engine');
      const wantEst = band === 'easy' ? 3 : band === 'hard' ? 8 : 5;
      const poolN = labTune ? Math.min(Math.max(take * 4, take), 40) : take;
      let rows = w.src === 'engine'
        ? await fetchByChapter(p.subject, w.name, poolN, band)
        : await fetchByKp(p.subject, w.name, poolN, band);
      if (labTune && Array.isArray(rows) && rows.length > take) {
        // 0.7.2：有账本就按「这道题的预测正确率」贴近 ZPD 目标挑（每题带自己的难度估计），
        // 没有账本（新用户/没练过这个章节）才退回按 difficulty_est 的三档目标挑。
        const E2 = window.__ENGINE2__;
        rows = rows
          .map((q) => {
            let oc = 0;
            try { oc = Array.isArray(q.options) ? q.options.length : JSON.parse(q.options || '[]').length; } catch { oc = 0; }
            // 注意：这里不能叫 p —— 外层 for (const p of plan) 的 p 会被块级同名声明遮蔽，
            // 初始值里的 p.subject 会命中「尚未初始化」的新变量，直接抛 TDZ 错误。
            const pred = E2.predict({ sub: p.subject, chapter: q.chapter || w.name, type: q.type, optionCount: oc, qid: q.id });
            const est = Number(q.difficultyEst ?? q.difficulty) || 5;
            const score = pred == null
              ? Math.abs(est - wantEst) / 9
              : Math.abs(pred - (E2.ZPD_TARGET || 0.75));
            return { q, score: score + Math.random() * 0.06 };
          })
          .sort((a, b) => a.score - b.score)
          .map((x) => x.q);
      }
      let got = 0;
      for (const q of rows) {
        const id = q.id ?? q.questionId;
        if (id == null || seen.has(id)) continue;
        if (!grading.isGradable(q)) continue;
        seen.add(id); qs.push(q); hit++; got++;
        if (hit >= wantKp || got >= take) break;
      }
      if (got) focus.push({ name: w.label || w.name, rate: Math.round(w.rate * 100), sub: p.subject, src: w.src });
    }
    if (hit < p.n) {
      try {
        // 只抽客观题（单选/多选/判断）：综应、申论大部分是主观题，抽进每日任务等于给用户发作文题
        const got = await fetchPool(p.subject, p.n - hit);
        for (const q of got || []) {
          const id = q.id ?? q.questionId;
          if (id == null || seen.has(id)) continue;
          seen.add(id); qs.push(q); hit++;
          if (hit >= p.n) break;
        }
      } catch { /* ignore */ }
    }
    if (hit < p.n) short.push({ subject: p.subject, n: p.n - hit });
  }
  S.dailyFocus = focus.slice(0, 3);
  // 某科客观题不够（典型是综应），缺额按权重转给其余科目，别让用户少做题
  for (const s of short) {
    const donors = plan.filter((x) => x.subject !== s.subject);
    if (!donors.length) break;
    for (const d of donors) {
      if (s.n <= 0) break;
      try {
        const got = await api(`/api/practice?subject=${encodeURIComponent(d.subject)}&n=${s.n}&mock=0&year=10&difficulty=random&types=1,2,3,5`);
        for (const q of got || []) {
          const id = q.id ?? q.questionId;
          if (id == null || seen.has(id)) continue;
          seen.add(id); qs.push(q); s.n--;
          if (s.n <= 0) break;
        }
      } catch { /* ignore */ }
    }
  }
  // 各科都凑不够时，用主科补齐
  if (qs.length < n) {
    try {
      const more = await api(`/api/practice?subject=${encodeURIComponent(dailySubject())}&n=${n - qs.length}&mock=0&year=10&difficulty=random`);
      for (const q of more || []) { const id = q.id ?? q.questionId; if (!seen.has(id)) { seen.add(id); qs.push(q); } }
    } catch { /* ignore */ }
  }
  const list = qs.slice(0, n);
  return list;
}
/* ---------- 基础测评：组卷 ---------- */
// 每个模块（chapter）抽 6 题，按「2 易 + 3 中 + 1 难」分层，
// 目的是排序「哪块最弱」，不是报分数——36 题的样本算不出可信的总分。
async function buildDiagPaper(onStep) {
  const subject = dailySubject();
  let chapters = [];
  try { chapters = await api('/api/chapters?mock=0&year=10&subject=' + encodeURIComponent(subject)); } catch { chapters = []; }
  // 目录收录未归类的题目以保证可浏览，但测评只抽有明确归属的模块。
  const mods = (chapters || [])
    .filter((g) => g?.group && !['未分类', '综合材料'].includes(g.group) && Number(g.total) >= 12)
    .sort((a, b) => Number(b.total) - Number(a.total))
    .slice(0, 6);
  // 每个模块 2 易 / 3 中 / 1 难，直接按档位抽（档位来自 difficulty_est 的章节内分位，
  // 比之前「先抽 20 道再自己分桶」准得多 —— 老库里 78% 的题都标的是 5，分桶经常分不出来）
  const PLAN = practiceState.diagnosticPlan;
  const qs = [];
  const seen = new Set();
  for (let mi = 0; mi < mods.length; mi++) {
    const g = mods[mi];
    if (onStep) onStep(mi, mods.length, g.group);
    // 让出一帧，遮罩的进度条/文字才有机会重绘（下面三次 /api/practice 是同步原生调用）
    await new Promise((r) => setTimeout(r, 24));
    const bucket = {};
    const fetchBand = async (band,n) => {
      try {
        const rows = await api(`/api/practice?subject=${encodeURIComponent(subject)}&group=${encodeURIComponent(g.group)}&n=${n}&mock=0&year=10&difficulty=${band}&types=1,2,3,5`);
        bucket[band] = Array.isArray(rows) ? rows.filter(grading.isGradable) : [];
      } catch { bucket[band] = []; }
    };
    await Promise.all(PLAN.map(([band])=>fetchBand(band,12)));
    let selected = practiceState.chooseDiagnosticGroup(bucket,seen);
    if (selected.length < 6) {
      await fetchBand('random',24);
      selected = practiceState.chooseDiagnosticGroup(bucket,seen);
    }
    for (const q of selected) {
      seen.add(String(q.id));
      qs.push({...q,chapter:g.group});
    }
  }
  return { subject, qs };
}

function diagLoading() {
  const el = document.createElement('div');
  el.className = 'diag-load';
  el.innerHTML = `<div class="spinner"></div>
    <div class="diag-load-t">正在给你抽题</div>
    <div class="diag-load-s">按 6 个模块 × 易/中/难 三层抽，大约 2–3 秒</div>
    <div class="diag-load-bar"><i></i></div>`;
  document.body.appendChild(el);
  const bar = el.querySelector('.diag-load-bar > i');
  const sub = el.querySelector('.diag-load-s');
  return {
    step(i, n, name) {
      if (bar) bar.style.width = Math.round(((i + 0.4) / Math.max(1, n)) * 100) + '%';
      if (sub) sub.textContent = `正在抽「${name || ''}」…（${Math.min(i + 1, n)}/${n}）`;
    },
    close() {
      if (bar) bar.style.width = '100%';
      el.remove();
    },
  };
}

// 通用「正在干点什么」遮罩：点按钮到出结果之间给个反馈，避免点了像没反应
function busyShow(title, sub) {
  const el = document.createElement('div');
  el.className = 'diag-load busy-load';
  el.innerHTML = `<div class="spinner"></div><div class="diag-load-t">${title || '正在处理'}</div>
    <div class="diag-load-s">${sub || ''}</div><div class="diag-load-bar"><i></i></div>`;
  document.body.appendChild(el);
  const bar = el.querySelector('.diag-load-bar > i');
  const t0 = Date.now();
  if (bar) requestAnimationFrame(() => { bar.style.width = '70%'; });
  return {
    done() {
      const left = 260 - (Date.now() - t0);
      const finish = () => { if (bar) bar.style.width = '100%'; el.remove(); };
      if (left > 0) setTimeout(finish, left); else finish();
    },
  };
}

async function startDiag(fromOnboard) {
  const load = diagLoading();
  const t0 = Date.now();
  // 抽得快的时候遮罩会一闪而过，反而像花屏；至少停 420ms，让人看清「在抽题」
  const minShow = async () => {
    const left = 420 - (Date.now() - t0);
    if (left > 0) await new Promise((r) => setTimeout(r, left));
  };
  let subject = '';
  let qs = [];
  try {
    const r = await buildDiagPaper((i, n, name) => load.step(i, n, name));
    subject = r.subject;
    qs = r.qs.filter(grading.isGradable);
  } catch (e) {
    await minShow();
    load.close();
    toast('抽题失败：' + (e.message || '未知错误'));
    return;
  }
  await minShow();
  load.close();
  if (!qs.length) { toast('暂时组不出测评题，可以先用每日任务练着'); return; }
  startPractice(qs, '基础测评', subject, 'diag');
  const P = S.practice;
  // 测评走考试态：不即时判分、不做解析卡，交卷后一次性出画像
  P.exam = true;
  P.limitSec = qs.length * 50;
  P.remaining = P.limitSec;
  P.deadline = Date.now() + P.limitSec * 1000;
  P.fromOnboard = !!fromOnboard;
  saveSession();
  renderPractice();
}

function buildDiagReport(P, used) {
  const byMod = new Map();
  const byKp = new Map();
  let right = 0;
  P.qs.forEach((q, i) => {
    if (P.answers[i]?.feedback?.ok == null) return;
    const ok = P.answers[i].feedback.ok;
    if (ok) right++;
    const mod = q.chapter || '未分类';
    const m = byMod.get(mod) || { name: mod, n: 0, ok: 0 };
    m.n++; if (ok) m.ok++; byMod.set(mod, m);
    if (q.kp) {
      const k = byKp.get(q.kp) || { name: q.kp, sub: q.subject || P.subject, n: 0, ok: 0 };
      k.n++; if (ok) k.ok++; byKp.set(q.kp, k);
    }
  });
  const rateOf = (x) => (x.n ? x.ok / x.n : 0);
  const modules = [...byMod.values()]
    .map((m) => ({ ...m, rate: rateOf(m), level: rateOf(m) >= 0.7 ? 'green' : rateOf(m) >= 0.4 ? 'yellow' : 'red' }))
    .sort((a, b) => a.rate - b.rate);
  const kps = [...byKp.values()].map((k) => ({ ...k, rate: rateOf(k) })).sort((a, b) => a.rate - b.rate).slice(0, 8);
  return {
    at: Date.now(), subject: P.subject, used: Math.round(used || 0),
    total: modules.reduce((sum,m)=>sum+m.n,0), right, modules, kps,
  };
}


/** 能力画像：唯一入口。首次测评只是往同一个账本里填第一批数据，之后做题继续累加。 */
function renderAbilityPage() {
  const mods = blendModules();
  const shown = mods.filter((m) => m.done);
  const score = abilityScore();
  const d = S.diag || loadDiag();
  const age = diagAgeDays();
  const weakest = shown.slice().sort((a, b) => a.rate - b.rate)[0];
  const radar = mods.map((m) => ({ chapter: m.chapter, c: m.nEff, ok: Math.round(m.rate * m.nEff), target: m.target }));
  const src = d && d.modules && d.modules.length
    ? `首次测评（36 题，${age == null ? '已保存' : age === 0 ? '今天' : age + ' 天前'}）+ 之后 ${shown.reduce((x, m) => x + m.c, 0)} 道做题记录`
    : `${shown.reduce((x, m) => x + m.c, 0)} 道做题记录（还没做首次测评）`;
  return `<div class="subpage-head"><button class="icon-btn" data-act="ability-back">‹</button><div class="subpage-title">能力画像</div><span style="width:38px"></span></div>
  <div class="card-sub" style="margin:-6px 0 14px">${src}</div>
  <div class="card rp-card">
    <div class="rp-top">
      ${ringSvg(score)}
      <div class="rp-top-txt">
        <div class="rp-top-t">按模块正确率折算的估分</div>
        <div class="rp-top-s">${weakest ? `最该补：${esc(weakest.chapter)} ${Math.round(weakest.rate * 100)}%` : '做几道题后出现'}</div>
        <div class="rp-top-s">${d && d.modules && d.modules.length ? '首测数据按 6 题/模块计权，越刷权重越低' : '样本少，标「粗判」'}</div>
      </div>
    </div>
    ${radar.some((x) => x.c > 0) ? radarSvg(radar) : '<div class="empty-state">还没有足够数据，先做首次测评或刷 20 道题</div>'}
    <div class="rp-legend"><i class="me"></i>我的 <i class="tg"></i>目标</div>
  </div>
  <div class="section-head"><h2 class="section-title">按模块看</h2><span class="muted" style="font-size:12px">红 = 先补</span></div>
  <div class="card list-card">${mods.map((m) => {
    const p = Math.round(m.rate * 100);
    const tag = m.c === 0 && m.priorW ? '仅首测' : m.thin ? '样本少' : '';
    return `<div class="rp-mod"><div class="subject-main"><div class="subject-title">${esc(m.chapter)}${tag ? ` <span class="tag">${tag}</span>` : ''}</div>
      <div class="subject-sub">做题 ${m.c}${m.priorW ? ` · 首测 ${m.priorW} 题` : ''} · 目标 ${m.target}%</div>
      <div class="rp-bar"><i style="width:${p}%;background:${p >= m.target ? 'var(--green)' : p >= m.target - 20 ? 'var(--amber)' : 'var(--red)'}"></i><b class="rp-tick" style="left:${m.target}%"></b></div></div>
      <div class="weak-pct">${p}%</div></div>`;
  }).join('')}</div>
  <div class="home-alt" style="margin-top:14px"><span>六维图 = 首测 + 日常记录，<b>不预测分数</b></span></div>
  <button class="btn ${d && d.modules && d.modules.length ? 'btn-ghost' : 'btn-primary'} btn-block" data-act="diag-redo" style="margin-top:12px">${d && d.modules && d.modules.length ? '重新测一次（36 题 · 约 25 分钟）' : '做首次测评（36 题 · 约 25 分钟）'}</button>
  <button class="btn btn-ghost btn-block" data-act="ability-back" style="margin-top:8px">返回</button>`;
}

function renderDiagResult() {
  const R = S.diagResult;
  if (!R) return renderExam();
  const pct = Math.round((R.right / Math.max(1, R.total)) * 100);
  const weak = R.modules[0];
  const lvText = { red: '要重点补', yellow: '有漏洞', green: '已掌握' };
  return `
  <div class="topline"><button class="icon-btn" data-act="diag-close">‹</button><span class="eyebrow">基础测评</span></div>
  <h1 class="page-title">你的能力画像</h1>
  <div class="card-sub" style="margin:-8px 0 14px">${esc(R.subject)} · ${R.total} 题 · 答对 ${R.right} · 用时 ${fmtTime(R.used || 0)}</div>
  <div class="card diag-hero">
    <div class="rbig">${pct}<i>%</i></div>
    <div class="rlab">这次测评的正确率</div>
    ${weak ? `<div class="diag-lead">最该补的是 <b>${esc(weak.name)}</b>（${Math.round(weak.rate * 100)}%）。已经按这个调整每日任务：新题会先从这里抽。</div>` : ''}
  </div>
  <div class="section-head"><h2 class="section-title">按模块看</h2><span class="muted" style="font-size:12px">红 = 先补</span></div>
  <div class="card list-card">${R.modules.map((m) => `
    <div class="diag-row">
      <div class="diag-main">
        <div class="diag-name">${esc(m.name)}<span class="tag ${m.level === 'red' ? 'warn' : m.level === 'green' ? 'ok' : ''}">${lvText[m.level]}</span></div>
        <div class="diag-bar"><i class="lv-${m.level}" style="width:${Math.round(m.rate * 100)}%"></i></div>
      </div>
      <div class="diag-pct">${Math.round(m.rate * 100)}%<span>${m.ok}/${m.n}</span></div>
    </div>`).join('')}</div>
  ${R.kps.length ? `<div class="section-head"><h2 class="section-title">最弱的考点</h2><span class="muted" style="font-size:12px">点一下直接练</span></div>
  <div class="card list-card">${R.kps.slice(0, 6).map((k) => `<button class="kp-diag-row" data-act="kp-practice" data-kp="${esc(k.name)}" data-subject="${esc(k.sub || R.subject)}"><span>${esc(k.name)}</span><em>${Math.round(k.rate * 100)}%</em><i class="chev">›</i></button>`).join('')}</div>` : ''}
  <div class="home-alt" style="margin-top:14px"><span>这份测评只用来排序强弱，<b>不预测分数</b></span><span class="home-alt-r">${S.diag ? '已保存' : ''}</span></div>
  <button class="btn btn-ghost btn-block" data-act="diag-redo" style="margin-top:12px">重新测一次</button>
  <button class="btn btn-primary btn-block" data-act="diag-close" style="margin-top:8px">回考试</button>`;
}


async function startDailyTask() {
  if (S.browsing) return openLibrary();
  if (onlyWriting()) return startWriting();
  const remain = dailyRemaining();
  if (remain <= 0) {
    // 今日新题额度用完，但还有到期题 → 直接进入复习，别只说一句「已完成」就把人挡在门外
    if (dueIds().length) { await reviewTrain(); return; }
    toast('今日任务已完成，想多练可以点「继续上次」或随机练习');
    return;
  }
  // 点下去先给反馈：挑题要查库、可能几百毫秒到几秒，不吭声就像按钮坏了
  if (S.dailyBusy) return;
  S.dailyBusy = true;
  const busy = busyShow('正在挑题', `今日还差 ${remain} 题，先补薄弱点再补到期复习`);
  try {
  const qs = [];
  const seen = new Set();
  // 先安排到期复习：错过的题不补，明天只会滚得更大
  const rq = Math.min(reviewQuota(), remain);
  if (rq > 0) {
    // 到期题并发取：以前是一道一道 await，到期 40 道时（每道一次原生查询）界面会静默好几秒
    const queue=loadReviewState();
    const ids = dueIds().slice(0, rq);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(6, ids.length) }, async () => {
      for (;;) {
        const i = cursor++;
        if (i >= ids.length) return;
        try {
          const pid=queue[ids[i]]?.paperId;
          const q = await api('/api/question?id=' + encodeURIComponent(ids[i])+(pid?'&paperId='+encodeURIComponent(pid):''));
          if (q && !q.blocked && String(q.id)===String(ids[i]) && !seen.has(q.id)) { seen.add(q.id); qs.push(q); }
        } catch { /* 查询失败时下次重试，不修改复习计划 */ }
      }
    });
    await Promise.all(workers);
  }
  const newN = Math.min(remain - qs.length, DAILY_NEW_BATCH);   // 首页说「还差 N 道」就给 N 道（单次上限 30，别一口气 50）
  if (newN > 0) {
    const fresh = await buildNewQuestions(newN);
    for (const q of fresh) {
      const id = q.id ?? q.questionId;
      if (id == null || seen.has(id)) continue;
      seen.add(id); qs.push(q);
    }
  }
  if (!qs.length) { toast('暂无题目'); return; }
  const rn = qs.length - Math.min(newN, qs.length);
  const label = rn > 0 ? `复习 ${rn} + 新题 ${qs.length - rn}` : `新题 ${qs.length}`;
  startPractice(qs, `今日任务 · ${label}`, qs[0].subject || dailySubject(), rn > 0 ? 'review' : 'new');
  } catch (e) {
    toast('挑题失败：' + (e.message || '未知错误'));
  } finally {
    busy.done();
    S.dailyBusy = false;
  }
}
function openSmartPaper() {
  const d = S.smart;
  const weak = weakPoints();
  const chip = (key, val, label, active) => `<button class="chip ${active ? 'active' : ''}" data-smart="${key}" data-val="${val}">${label}</button>`;
  const typeActive = d.types.join(',');
  sheet(`<div class="sheet-head"><b>智能组卷</b><button class="sheet-close">✕</button></div>
    <div class="filter-label">范围</div><div class="chips">${chip('scope', 'weak', '薄弱优先', d.scope === 'weak')}${chip('scope', 'all', '全部模块', d.scope === 'all')}</div>
    <div class="card-sub" style="margin:6px 0 12px">${d.scope === 'weak' ? `薄弱：${weak.map((w) => w.label || w.name).slice(0, 3).join(' / ') || '先做几道题才有薄弱数据'}` : '按官方卷型模块配额组卷'}</div>
    <div class="filter-label">题量</div><div class="chips">${[15, 20, 30, 50].map((n) => chip('count', n, `${n} 题`, d.count === n)).join('')}</div>
    <div class="filter-label">难度</div><div class="chips">${[['random', '随机'], ['easy', '基础'], ['balanced', '进阶'], ['hard', '挑战']].map(([v, l]) => chip('difficulty', v, l, d.difficulty === v)).join('')}</div>
    <div class="filter-label">年份</div><div class="chips">${[['all', '全部'], ['3', '近 3 年'], ['5', '近 5 年'], ['10', '近 10 年']].map(([v, l]) => chip('year', v, l, d.year === v)).join('')}</div>
    <div class="filter-label">题型</div><div class="chips">${[['1', '单选'], ['1,2,3,5', '客观题'], ['2', '多选'], ['3', '不定项'], ['5', '判断']].map(([v, l]) => chip('types', v, l, typeActive === v || (v === '1,2,3,5' && typeActive === '1,2,3'))).join('')}</div>
    <div class="card-sub" style="margin:8px 0 12px">${dailySubject() === '事业编·公基' ? '按公基题库及所选条件抽题' : '按所选题量分配模块，材料题保留完整题组'}</div>
    <button class="btn btn-primary btn-block" data-act="smart-start">生成试卷</button>`);
}
async function startSmartPaper() {
  const d = S.smart;
  const subject = dailySubject();
  closeSheet();
  toast('正在组卷…');
  try {
    const r = await api('/api/paper/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject, count: d.count, difficulty: d.difficulty, types: d.types, year: d.year, mock: '0',
        weak: d.scope === 'weak' ? weakPoints().map((w) => w.name) : [],
      }),
    });
    if (!r || r.ok === false) { toast(r?.error || '组卷失败'); return; }
    if (!Array.isArray(r.questions) || !r.questions.length) { toast('题库资源不足，换个条件试试'); return; }
    startPractice(r.questions, r.title || '智能组卷', r.subject || subject, 'smart');
    if (r.notice) setTimeout(() => toast(r.notice), 300);
  } catch (e) { toast(e.message); }
}
async function startExam(n = 10, title = '模拟考试', subject='', fromCard=false) {
  if (writingSubject(subject) || (!subject && onlyWriting())) return startWriting(subject || dailySubject());
  S.examResult = null;
  $('#practice').hidden = false;
  $('#p-body').innerHTML = '<div class="spinner"></div>';
  try {
    // 组卷菜单也走「考试组合」：选的是浙江统考就只出职测题，
    // 不会再因为公基题多就把整场模考刷成公基。主观题不进模考（没法自动判分）。
    const plan = subject ? [{subject,n}] : quotaFor(n, true);
    const parts = [];
    const seen = new Set();
    for (const p of plan) {
      if (p.n <= 0) continue;
      const rows = await fetchPool(p.subject, p.n);
      for (const q of rows) {
        const k = String(q.questionId || q.id);
        if (seen.has(k) || !grading.isGradable(q)) continue;
        seen.add(k); parts.push(q);
      }
    }
    const qs = parts;
    if (!qs.length) { $('#practice').hidden = true; toast('暂无题目'); return; }
    const primary = (plan.find((p) => p.n > 0) || {}).subject || dailySubject();
    const seconds = examDuration(qs.length,primary);
    const begin=()=>startPractice(qs, `${title} · ${qs.length} 题`, primary, 'exam', {
      exam:true, remaining:seconds, limitSec:seconds, deadline:Date.now()+seconds*1000
    });
    if (fromCard && qs.length!==n) {
      $('#practice').hidden=true;
      sheet(`<div class="sheet-head"><b>核对本次题量</b><button class="sheet-close" aria-label="关闭">✕</button></div>
        <p class="card-sub">原计划 ${n} 题。本次可用 ${qs.length} 题 · ${examTimeLabel(seconds)}，确认后开始计时。</p>
        <button class="btn btn-primary btn-block pending-back" data-reduced-start>开始本次考试</button>
        <button class="btn btn-ghost btn-block" data-act="close-sheet">重新选择</button>`);
      $('#sheet [data-reduced-start]').onclick=()=>{closeSheet();begin()};
      return;
    }
    begin();
  } catch (e) {
    $('#practice').hidden = true;
    toast(e.message);
  }
}
let examSubmitting = false;
function requestSubmitExam() {
  const P = S.practice;
  saveCurrentAnswer();
  if (!P.open) return;
  const blankIdx = P.qs.map((q,i) => (!hasSel(P.answers[i]?.selected) && !P.answers[i]?.text?.trim() ? i : -1)).filter(i=>i>=0);
  const blanks = blankIdx.length;
  if (!blanks) { submitExam(); return; }
  const fg = P.flagged || {};
  const flagIdx = Object.keys(fg).filter((k) => fg[k]).map(Number).sort((a, b) => a - b);
  const short = (arr, n) => arr.slice(0, n).map((i) => `<span class="nb">${i + 1}</span>`).join('、') + (arr.length > n ? ` 等 ${arr.length} 题` : '');
  sheet(`<div class="sheet-head"><b>确认交卷</b><button class="sheet-close">✕</button></div>
    <div class="card-sub" style="margin:0 0 10px">还有 <b>${blanks}</b> 题未作答。可判分的客观题未答按错题计。</div>
    <div class="submit-blank">未答：${short(blankIdx, 20)}</div>
    ${flagIdx.length ? `<div class="submit-blank flag">待定：${short(flagIdx, 20)}</div>` : ''}
    <button class="btn btn-primary btn-block" style="margin-top:14px" data-act="exam-submit-confirm">确定交卷</button>
    <button class="btn btn-ghost btn-block" style="margin-top:8px" data-act="close-sheet">回去再看两题</button>`);
}
async function submitExam() {
  const P = S.practice;
  if (!P.open || examSubmitting) return;
  examSubmitting = true;
  try {
    saveCurrentAnswer();
    tickQCost();
    saveSession();
    clearInterval(P.timer);
    const graded = [];
    // 先核对整卷，再写记录。任一题读取失败时保留整份作答，允许重试。
    for (const [i, q] of P.qs.entries()) {
      const answer = P.answers[i];
      if (!hasSel(answer?.selected)) {
        P.answers[i] = { ...answer, selected:[], confirmed:false, feedback:grading.checkAnswer(q, []) };
        continue;
      }
      graded.push({i,q,answer,cost:Number(P.qCost?.[i])||0});
    }
    if(graded.length) {
      const answers=graded.map(({q,answer})=>({questionId:q.id,paperId:q.paperId,selected:answer.selected}));
      const post=(path,data)=>api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      const result=answers.some(a=>String(a.questionId).startsWith('custom-'))
        ? await Promise.all(answers.map(async a=>({...a,...await post('/api/check',a)})))
        : await post('/api/check/batch',{answers});
      if(!Array.isArray(result) || result.length!==graded.length) throw Error('判分结果不完整');
      graded.forEach((item,i)=>{
        const row=result[i];
        if (!row || String(row.questionId)!==String(item.q.id) || (+item.q.paperId && +item.q.paperId!==+row.paperId) ||
            ![true,false,null].includes(row.ok)) throw Error('判分与题号不匹配');
        item.result=row;
      });
    }
    const pending=graded.filter(({i,result})=>!P.recorded[i] && result.ok!=null);
    if (pending.length) {
      const records=pending.map(({i,q,answer,result,cost})=>({
        questionId:q.id,paperId:q.paperId,subject:q.subject||P.subject,chapter:q.chapter,type:q.type,
        selected:selArr(answer.selected),correct:result.ok,costMs:cost,attemptId:P.submissionId+'-'+i,
        diff:Number(q.difficultyEst||q.difficulty||5),autoDrop:S.settings.dropFixed!==false
      }));
      const ack=await api('/api/records/batch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({records})});
      if (!ack?.ok || Number(ack.added)+Number(ack.duplicates)!==records.length) throw Error('未收到完整的保存回执');
      for(const {i} of pending)P.recorded[i]=true;
      saveSession();
    }
    for (const { i, q, answer, result, cost } of graded) {
      P.answers[i] = { ...answer, confirmed: true, feedback: result };
      if (result.ok != null && !P.reviewUpdated[i]) {
        updateReview(q.id,result.ok,cost,q.difficulty,q.paperId);
        P.reviewUpdated[i] = true;
      }
    }
    const right = graded.filter(({ result }) => result.ok === true).length;
    archiveWriting(P);
    await finishExam(P, right);
  } catch (error) {
    if (P.open) {
      P.qStart = Date.now();
      saveSession();
      if (P.remaining > 0) startPracticeTimer(P);
      toast('交卷失败，已保留作答，请重试。' + (error?.message || ''), 4200);
    } else {
      toast('成绩已保存，请在模考历史查看', 3500);
    }
  } finally {
    examSubmitting = false;
  }
}

async function finishExam(P, right) {
  P.lastWrongIds = P.qs.filter((q, i) => P.answers[i]?.feedback?.ok === false).map((q) => q.id);
  await attachKeypoints(P.qs);
  const diagUsed = Math.max(0, (P.limitSec || 0) - P.remaining);
  if (P.kind === 'diag') {
    // 测评不进模考历史：它不是一次考试，是给引擎喂的先验
    const rep = buildDiagReport(P, diagUsed);
    feedEngine(P);
    saveDiag(rep);
    S.diagResult = rep;
    S.examResult = null;
    P.tasks?.cancelAll(); P.open = false; resumeWeeklyBackup();
    clearSession();
    $('#practice').hidden = true;
    try { await refreshStats(); } catch { /* ignore */ }
    go('exam');
    toast('测评完成，已按结果调整每日任务的出题重点');
    return;
  }
  const used = diagUsed;
  const wrong = P.lastWrongIds.length;
  const blank = P.qs.filter((q,i) => !hasSel(P.answers[i]?.selected) && P.answers[i]?.feedback?.ok === false).length;
  const flagged = Object.keys(P.flagged || {}).filter(k => P.flagged[k]).map(Number).sort((a,b) => a-b);
  const archive = practiceState.archiveExam(P, right, used, flagged);
  saveExamHistory(archive);
  P.tasks?.cancelAll(); P.open = false; resumeWeeklyBackup();
  clearSession();
  $('#practice').hidden = true;
  feedEngine(P);
  try { await refreshStats(); } catch { /* ignore */ }
  S.examResult = {
    ...archive,
    costs: archive.items.map(item => item.cost),
    items: P.qs.map((q,i) => ({ q, a:P.answers[i] || null })),
  };
  reviewFilter = wrong > 0 ? 'wrong' : 'all';
  sheet(`<div class="sheet-head"><b>交卷完成</b><button class="sheet-close">✕</button></div><div style="text-align:center;padding:8px 0 18px"><div style="font-size:38px;font-weight:750;letter-spacing:-.03em">${right} / ${archive.total}</div><div class="card-sub">答对 ${right} 题 · 未答 ${blank} 题${archive.unscored ? " · 不计分 " + archive.unscored + " 题" : ""} · 用时 ${fmtTime(used)}</div></div><button class="btn btn-primary btn-block" data-act="exam-review">查看逐题解析</button>${wrong ? `<button class="btn btn-ghost btn-block" data-act="retry-wrong" style="margin-top:8px">错题再练（${wrong} 题${blank ? '，含未答' : ''}）</button>` : ''}<button class="btn btn-ghost btn-block" data-act="finish-home" style="margin-top:8px">回到首页</button>`);
  refreshAfterResult();
}
function questionUrl(id, paperId) {
  return '/api/question?id=' + encodeURIComponent(id) + (paperId ? '&paperId=' + encodeURIComponent(paperId) : '');
}
async function fetchQuestions(ids, paperIds = [], keepPositions = false) {
  const arr = await Promise.all(ids.map(async (id, idx) => {
    const paperId = paperIds?.[idx];
    const q = await api(questionUrl(id, paperId)).catch(() => null);
    if (!q || String(q.id) !== String(id) || (paperId && String(q.paperId) !== String(paperId))) return null;
    return q;
  }));
  return keepPositions ? arr : arr.filter(Boolean);
}
/** 给题目补考点名（question_keypoints 表）。报告要按考点下钻，题面本身不带考点 */
async function attachKeypoints(qs) {
  const ids = (qs || []).map((q) => q && q.id).filter((x) => x != null);
  if (!ids.length) return qs;
  try {
    const map = await api('/api/kp?ids=' + ids.join(','));
    for (const q of qs) { if (q && map && map[q.id] != null) q.kp = map[q.id]; }
  } catch { /* 拿不到考点不影响报告主体 */ }
  return qs;
}
async function resumeSession(key = SESSION_KEY, id) {
  if (S.resuming || S.practice.open) return;
  const s = loadSession(key,id);
  if (!s) { toast('没有可继续的练习'); return; }
  $('#practice').hidden = false;
  $('#p-body').innerHTML = '<div class="spinner"></div>';
  S.resuming = true;
  let qs;
  try { qs = await fetchQuestions(s.ids, s.paperIds || s.ids.map(() => s.paperId || null)); }
  finally { S.resuming = false; }
  if (S.practice.open) return;
  if (qs.length !== s.ids.length) { $('#practice').hidden = true; toast('部分题目暂时无法读取，已保留练习进度'); return; }
  if (s.kind === 'diag' && Array.isArray(s.diagChapters) && s.diagChapters.length === qs.length) {
    qs.forEach((q,i) => {
      const name = s.diagChapters[i];
      if (typeof name === 'string' && name.trim() && name.length <= 80) q.chapter = name;
    });
  }
  startPractice(qs, s.title, s.subject, s.kind, s);
}
/* ---------- 模考历史（本地存档） ---------- */
const EXAM_HIST_KEY = 'sg_exam_history_v1';
// 交卷后复盘页的筛选：all=全部 / wrong=错题（含未答）/ flag=待定
let reviewFilter = 'all';
function loadExamHistory() {
  try {
    const a = JSON.parse(localStorage.getItem(EXAM_HIST_KEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch { return []; }
}
function saveExamHistory(rec) {
  const history = loadExamHistory().filter(row => !rec.submissionId || row.submissionId !== rec.submissionId);
  history.push(rec);
  while (history.length > 50) history.shift();
  try { localStorage.setItem(EXAM_HIST_KEY, JSON.stringify(history)); }
  catch { throw new Error('模考历史未能保存，请释放本机空间'); }
}
function openExamHistory() {
  const a = loadExamHistory().slice().reverse();
  const rows = a.map((r) => {
    const rate = r.total ? Math.round((r.right / r.total) * 100) : 0;
    const score = Math.round((r.right / (r.total || 1)) * 1000) / 10;
    const d = new Date(r.ts);
    const when = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const canOpen = Array.isArray(r.items) && r.items.length;
    return `<div class="hist-row${canOpen ? ' openable' : ''}"${canOpen ? ` data-act="hist-detail" data-ts="${r.ts}"` : ''}>
      <div class="hist-main"><div class="hist-title">${esc(r.title || '模考')}</div>
      <div class="hist-sub">${when} · ${esc(r.kind || '随机')} · ${r.total} 题 · 用时 ${fmtTime(r.used || 0)}${canOpen ? ' · 点开复盘' : ''}</div></div>
      <div class="hist-score"><b>${score}</b><span>${r.right}/${r.total} · ${rate}%</span></div>
    </div>`;
  }).join('');
  sheet(`<div class="sheet-head"><b>模考成绩单</b><button class="sheet-close">✕</button></div>
    <div style="max-height:62vh;overflow-y:auto">${rows || '<div class="empty-state">还没有模考记录<br><span class="muted">交卷一次就会出现在这里</span></div>'}</div>`);
}
/* 打开某一场的逐题复盘：从本地存档恢复（题目本体从题库按 id 取，不用联网） */
async function openHistDetail(ts) {
  const rec = loadExamHistory().find((x) => Number(x.ts) === Number(ts));
  if (!rec) { toast('这条记录已不在本地'); return; }
  if (!Array.isArray(rec.items) || !rec.items.length) { toast('这次模考没有存逐题记录'); return; }
  const qs = await fetchQuestions(rec.items.map((it) => it.id), rec.items.map((it) => it.paperId), true);
  await attachKeypoints(qs);
  const restored = practiceState.restoreExamItems(rec, qs, isMultiOf);
  if (!restored.items.length) { toast('这些题已不在当前题库里'); return; }
  if (restored.missing) toast('部分题目在当前题库中不可用，原始记录已保留');
  S.examResult = { ...rec, ...restored, fromHistory:true };
  reviewFilter = S.examResult.right < S.examResult.total ? 'wrong' : 'all';
  closeSheet();
  go('exam');
}

/* 真题整卷模考：把一份真卷原样做一遍，计时交卷 */
async function browseCollection(id,offset=0,previous=[]) {
  const version=S.lib.collectionRequest=(S.lib.collectionRequest||0)+1;
  try {
    const page=await api('/api/papers/'+id+'?limit=20&offset='+offset);
    if(version!==S.lib.collectionRequest || page.subjectName!==S.lib.subject || S.lib.view!=='papers' || S.examPapers) return;
    if (page.kind!=='collection' || !page.questions?.length) {toast('当前分组没有可练题目');return;}
    S.lib.collection={page,offset,previous};
    sheet('<div class="sheet-head"><b>'+esc(page.name)+'</b><button class="sheet-close">✕</button></div>'+
      '<div class="card-sub">第 '+(previous.length+1)+' 组 · 本组 '+page.questions.length+' 题 · 共 '+page.questionCount+' 题</div>'+
      '<p>'+esc(materialText(page.questions[0].content).slice(0,80))+'…</p>'+
      '<button class="btn btn-primary btn-block" data-act="collection-start">练这一组</button>'+
      (previous.length?'<button class="btn btn-ghost" data-act="collection-step" data-back="1">上一组</button>':'')+
      (page.nextOffset!=null?'<button class="btn btn-ghost" data-act="collection-step">下一组</button>':''));
  } catch(e){toast(e.message);}
}

async function startPaperExam(paperId, name, subject) {
  S.examResult = null;
  $('#practice').hidden = false;
  $('#p-body').innerHTML = '<div class="spinner"></div>';
  try {
    const p = await api('/api/papers/' + encodeURIComponent(paperId));
    const qs = p.questions || [];
    if (p.kind==='collection' || !qs.length) { $('#practice').hidden = true; toast('这份卷子暂无可练题目'); return; }
    startPractice(qs, p.name || name || '整卷模考', p.subjectName || subject, 'paper');
    const P = S.practice;
    P.exam = true;
    P.paperId = Number(paperId) || 0;
    // 年份/地区记下来，交卷后进成绩单，用来做「按年份 / 按省份」的趋势对比
    const ym = String(p.name || name || '').match(/20\d{2}/);
    P.paperYear = ym ? Number(ym[0]) : 0;
    P.paperRegion = String(p.category || '').trim();
    P.limitSec = Math.max(600, qs.length * 55);   // 行测约 55 秒/题，最少 10 分钟
    P.remaining = P.limitSec;
    P.deadline = Date.now() + P.limitSec * 1000;
    renderPractice();
    saveSession();
  } catch (e) {
    $('#practice').hidden = true;
    toast(e.message);
  }
}

function openAnswerCard() {
  const P = S.practice;
  saveCurrentAnswer();
  const isDone = (a) => P.exam ? hasSel(a?.selected)||!!a?.text?.trim() : attempted(a);
  const fg = P.flagged || {};
  const cells = P.qs.map((q, i) => {
    const a = P.answers[i];
    const cls = [isDone(a) ? 'done' : '', fg[i] ? 'flag' : '', i === P.idx ? 'cur' : ''].filter(Boolean).join(' ');
    return `<button class="ag-cell ${cls}" data-jump="${i}">${i + 1}</button>`;
  }).join('');
  const answered = P.qs.filter((q, i) => isDone(P.answers[i])).length;
  const nFlag = Object.keys(fg).filter((k) => fg[k]).length;
  const blank = P.qs.length - answered;
  sheet(`<div class="sheet-head"><b>答题卡</b><button class="sheet-close">✕</button></div>
    <div class="ag-legend"><span><i class="ag-dot done"></i>已答 ${answered}</span><span><i class="ag-dot"></i>未答 ${blank}</span><span><i class="ag-dot flag"></i>待定 ${nFlag}</span></div>
    <div class="answer-grid">${cells}</div>
    <div class="card-sub" style="text-align:center;margin-top:12px">点击题号跳转 · 顶栏旗子图标可标记待定</div>
    ${P.exam ? `<button class="btn btn-primary btn-block" style="margin-top:12px" data-act="exam-submit">交卷（还剩 ${fmtTime(P.remaining)}）</button>` : '<button class="end-link" data-act="finish-practice">结束练习</button>'}`);
}
function openNoteSearch() {
  const notes = S.review.data.notes || [];
  const render = (kw) => {
    const q = String(kw || '').trim().toLowerCase();
    const list = q ? notes.filter((n) => `${n.content} ${n.note} ${n.chapter}`.toLowerCase().includes(q)) : notes;
    return list.length ? list.map((n) => `<div class="list-item" data-note-qid="${n.questionId}" style="cursor:pointer"><div class="list-main"><div class="item-snippet">${esc(n.note || n.content || '(无内容)')}</div><div class="item-bottom"><span class="tag">${esc(n.subject || '')}</span><span class="tag">${esc(n.chapter || '')}</span></div></div></div>`).join('') : '<div class="empty-state">没有匹配的笔记</div>';
  };
  sheet(`<div class="sheet-head"><b>搜索笔记</b><button class="sheet-close">✕</button></div><input class="field" id="note-search-input" placeholder="输入笔记或题干关键词"><div id="note-search-list" style="max-height:55vh;overflow-y:auto;margin-top:10px">${render('')}</div>`);
  const input = $('#note-search-input');
  input.oninput = () => { $('#note-search-list').innerHTML = render(input.value); };
  $('#note-search-list').onclick = (e) => {
    const b = e.target.closest('[data-note-qid]');
    if (!b) return;
    closeSheet();
    openQuestionById(Number(b.dataset.noteQid), '笔记');
  };
  setTimeout(() => input.focus(), 80);
}

function openCorrection() {
  const q=currentQ();
  if(q)feedback.edit({questionId:q.questionId||q.id,paperId:q.paperId});
}

async function openNoteEditor() {
  const p = S.practice, q = currentQ(), idx = p.idx, tasks = p.tasks;
  if (!p.open || !q || p.exam) return;
  // 一题一笔记。异步读写都使用点开时的题目，不能在保存时再取 currentQ()。
  const target = { questionId:q.id, paperId:q.paperId, subject:q.subject || p.subject, chapter:q.chapter };
  const number = idx + 1;
  const header = `<div class="sheet-head"><b id="note-heading">第 ${number} 题 · 写笔记</b><button class="sheet-close" aria-label="关闭笔记">✕</button></div>`;
  sheet(header + '<div id="note-loading" role="status">正在读取笔记…</div>');
  const loading = $('#note-loading');
  let existing;
  try {
    const data = await api('/api/notes?qid=' + encodeURIComponent(target.questionId));
    const row = data?.list?.[0];
    if (!Array.isArray(data?.list) || data.list.length > 1 ||
        (row && String(row.questionId ?? row.question_id) !== String(target.questionId))) throw Error('笔记与题号不符');
    existing = row?.note || '';
  } catch {
    if (loading.isConnected) { closeSheet(); toast('未能读取原笔记，请重试。原内容未改动。',3200); }
    return;
  }
  if (!loading.isConnected) return;
  if (!p.open || p.tasks !== tasks || p.idx !== idx || currentQ() !== q) { closeSheet(); return; }
  sheet(header + (S.settings.autoNext ? '<p class="note-paused">已暂停自动翻页</p>' : '') +
    `<textarea class="field" id="note-text" aria-labelledby="note-heading" rows="6" maxlength="500" placeholder="记录思路、易错点、口诀…">${esc(existing)}</textarea>
    <button class="btn btn-primary btn-block note-save" data-act="note-save">保存到第 ${number} 题</button>`);
  const input = $('#note-text'), save = $('#sheet [data-act="note-save"]');
  input.value = existing;
  save.onclick = async event => {
    event.stopPropagation();
    if (save.disabled) return;
    const note = input.value.trim();
    if (!note) { toast('笔记不能为空'); input.focus(); return; }
    save.disabled = true;
    input.readOnly = true;
    try {
      await api('/api/notes', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...target,note})});
      S.review.loaded.notes = false;
      if (save.isConnected) {
        closeSheet();
        practiceHint('已保存到第 ' + number + ' 题');
      }
    } catch (err) {
      toast('笔记未保存，请重试。' + err.message, 3200);
    } finally {
      save.disabled = false;
      input.readOnly = false;
    }
  };
  input.focus({preventScroll:true});
}
function scrollAi(target = 'card') {
  const p = S.practice, q = currentQ(), session = p.tasks;
  setTimeout(() => {
    if (!p.open || session !== p.tasks || currentQ() !== q) return;
    const el = document.querySelector(target === 'chat' ? '.ai-chat' : '.ai-card');
    if (el) el.scrollIntoView({ block: 'center' });
  }, 40);
}
/**
 * 主观题（申论/综应）作答 + AI 批改面板。
 * 批改走后端 /api/ai/grade，用的是「申论批改 AI」那个 agent（role=shenlun-grader），
 * 它挂的内置技能就是 shenlun-master，会在 callChat 里自动注入 SKILL.md 全文。
 */
function gradeBox(q) {
  const P = S.practice;
  const saved = P.answers[P.idx] || {};
  const g = saved.grade?.answer != null && saved.grade.answer !== (saved.text || '').trim() ? null : saved.grade;
  const sk = S.graderSkill || null;
  const skLine = sk
    ? `技能 ${esc(sk.name)}${sk.loaded ? `（已装载${sk.files ? ' ' + sk.files + ' 个文件' : ''}）` : '（批改时自动注入）'}`
    : '内置技能 shenlun-master';
  const needKey = !!(g && /api_key|未配置/.test(g.content || ''));
  return `<div class="grade-box">
    <div class="grade-h"><b>AI 批改</b><span class="grade-sub">写下你的作答，按阅卷标准逐点给分；用的是${skLine}</span></div>
    <textarea class="field grade-input" id="grade-input" rows="6" placeholder="把作答写在这里（分条、带序号更容易采分）">${esc(saved.text || '')}</textarea>
    <div class="grade-acts">
      <button class="btn btn-ghost btn-sm" data-act="show-answer">看参考答案</button>
      <button class="btn btn-primary btn-sm" data-act="ai-grade" ${P.gradeLoading ? 'disabled style="opacity:.45"' : ''}>${P.gradeLoading ? '批改中…' : '批改这份作答'}</button>
    </div>
    ${P.gradeLoading ? '<div class="ai-loading"><span class="spinner ai-spinner"></span><span>AI 正在按阅卷标准批改…</span></div>' : ''}
    ${g ? `<div class="grade-card">${g.score ? `<div class="grade-score">${esc(g.score)}</div>` : ''}<div class="grade-body">${aiRichText(g.content || '')}</div><div class="grade-foot">${g.fullScore ? `满分 ${g.fullScore} 分 · ` : ''}${skLine}</div>${needKey ? '<button class="btn btn-ghost btn-sm" data-act="ai" style="margin-top:10px">去配 AI Key →</button>' : ''}</div>` : ''}
  </div>`;
}
// 只有仍在同题时才碰 DOM，后台返回的结果只写入发起请求的答案槽。
function finishAiTask(task) {
  if (!task.valid()) return;
  const visible = task.visible();
  if (visible && task.kind !== 'grade' && $('#ai-chat-input')) task.patch({ chatDraft: $('#ai-chat-input')?.value || '' });
  task.finish();
  if (visible) {
    loadAnswerState();
    renderPractice();
    if (task.kind !== 'grade') scrollAi(task.kind === 'chat' ? 'chat' : 'card');
  }
  saveSession();
}
function practicePost(path, task, fields) {
  return api(path, {
    method: 'POST', signal: task.signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ questionId: task.q.id, paperId: task.q.paperId, ...fields }),
  });
}
async function aiGrade() {
  const P = S.practice;
  const box = $('#grade-input');
  const text = (box?.value || '').trim();
  if (text.length < 10) {
    toast('作答太短了，先写几句再批改');
    box?.focus();
    return;
  }
  const task = P.tasks?.start('grade');
  if (!task) return;
  const q = task.q;
  task.patch({ text: box.value });
  saveSession();
  P.gradeLoading = true;
  renderPractice();
  const unchanged = () => {
    if (!task.valid()) return false;
    const current = task.visible() ? $('#grade-input')?.value : undefined;
    if (current != null) task.patch({ text: current });
    return (task.answer().text || '').trim() === text;
  };
  try {
    await ensureBuiltinSkills().catch(() => 0);
    if (!task.valid()) return;
    if (!S.graderSkill) {
      const ags = await api('/api/ai/agents', { signal: task.signal }).catch(() => []);
      if (!task.valid()) return;
      const gd = (ags || []).find(x => x.role === 'shenlun-grader');
      S.graderSkill = { name: gd?.skill || 'shenlun-master', loaded: !!gd?.skill_loaded, files: gd?.skill_loaded?.files || 0 };
    }
    if (!unchanged()) { if (task.visible()) toast('作答已修改，请重新批改'); return; }
    const r = await practicePost('/api/ai/grade', task, { content: text });
    if (!unchanged()) { if (task.visible()) toast('作答已修改，请重新批改'); return; }
    const content = r?.result || r?.content || '';
    if (!content) throw new Error(r?.notice || r?.error || '没有拿到批改结果');
    const m = /【(?:评分|总分)】\s*([^\n]{1,40})/.exec(content);
    const score = m ? m[1].trim() : '';
    task.patch({ grade: { content, answer: text, score, fullScore: r.fullScore || '' } });
    // 已收到的有效批改需要落库，即使随后关闭练习也不取消这笔写入。
    api('/api/essays', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: q.id, paperId: q.paperId, subject: q.subject || '', chapter: q.chapter || '',
        answer: text, content, score, fullScore: r.fullScore || null }),
    }).then(() => {
      S.review.data.essays = null;
      if (task.answer().grade?.answer === text && task.answer().grade?.content === content) {
        task.answer().grade.recorded = true;
        if (P.open && P.qs[task.idx] === q) saveSession();
      }
      delete S.review.data.essayStats;
    }).catch(() => toast('批改结果未能写入历史，请保留当前练习'));
  } catch (e) {
    if (!unchanged()) return;
    const content = '批改失败：' + humanAiError(e.message);
    task.patch({ grade: { content, answer: text, score: '' } });
    if (task.visible()) toast(content);
  } finally { finishAiTask(task); }
}
async function aiExplain() {
  const P = S.practice;
  const task = P.tasks?.start('explain');
  if (!task) return;
  saveCurrentAnswer();
  P.aiLoading = true;
  P.aiError = '';
  renderPractice();
  scrollAi('card');
  try {
    const r = await practicePost('/api/ai/explain', task, { selected: P.selected, correct: P.feedback?.ok ?? null });
    task.patch({ ai: r.content || r.notice || r.error || 'AI 解析失败', cached: !!r.cached });
  } catch (e) {
    task.patch({ ai: 'AI 解析失败：' + humanAiError(e.message), cached: false });
  } finally { finishAiTask(task); }
}
async function sendAiFollowup() {
  const P = S.practice;
  const input = $('#ai-chat-input');
  const text = (input?.value || '').trim();
  if (!text) return;
  const task = P.tasks?.start('chat');
  if (!task) return;
  const q = task.q;
  input.value = '';
  P.aiChat = [...P.aiChat, { role: 'user', content: text }];
  const messages = P.aiChat;
  P.aiLoading = true;
  saveCurrentAnswer();
  saveSession();
  renderPractice();
  scrollAi('chat');
  try {
    const r = await practicePost('/api/ai/chat', task, {
      messages,
      questionData: { content: q.content, options: q.options, answer: q.answer, analysis: q.analysis, material: q.material },
      explanation: P.ai,
    });
    task.patch({ chat: [...messages, { role: 'assistant', content: r.content || r.notice || r.error || 'AI 没有返回内容' }] });
  } catch (e) {
    task.patch({ chat: [...messages, { role: 'assistant', content: '追问失败：' + humanAiError(e.message) }] });
  } finally { finishAiTask(task); }
}
function captureProfileFields() {
  const draft = S._draft;
  if (!draft || !$('#pf-name')) return;
  draft.examName = $('#pf-name').value;
  draft.examDate = $('#pf-date').value;
  draft.province = $('#pf-province').value;
}
function openProfile() {
  const scroll = $('#pf-name') ? $('#sheet .sheet')?.scrollTop || 0 : 0;
  if (!S._draft) S._draft = { ...S.profile };
  const p = S._draft;
  const provinces = p.province && !PROVINCES.includes(p.province) ? [p.province,...PROVINCES] : PROVINCES;
  sheet(`<div class="sheet-head"><b>备考档案</b><button class="sheet-close">✕</button></div>
    <label for="pf-name" class="filter-label">考试名称</label><input class="field" id="pf-name" value="${esc(p.examName || '')}" placeholder="如 事业单位联考">
    <div class="profile-pair">
      <div>
        <label for="pf-date" class="filter-label">考试日期（选填）</label><input class="field" id="pf-date" type="date" value="${esc(p.examDate || '')}">
      </div>
      <div>
        <label class="filter-label" for="pf-province">省份</label>
        <select class="field" id="pf-province">${provinces.map(x => `<option value="${esc(x)}" ${p.province === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      </div>
    </div>
    <div class="filter-label">考试类型</div><div class="chips">${['公务员', '事业编', '三支一扶'].map((x) => `<button class="chip ${p.examType === x ? 'active' : ''}" data-profile-exam="${x}">${x}</button>`).join('')}</div>
    ${planSubjects(p).every(([s])=>writingSubject(s))?'':`<div class="filter-label">每日题量</div><div class="chips">${[15, 20, 30, 50].map((x) => `<button class="chip ${p.dailyGoal === x ? 'active' : ''}" data-profile-goal="${x}" aria-pressed="${p.dailyGoal===x}">${x} 题</button>`).join('')}</div>`}
    ${planOptions(p)}
    <div class="profile-footer"><button class="btn btn-primary btn-block" data-act="profile-save">保存备考档案</button></div>`);
  if (scroll) $('#sheet .sheet').scrollTop = scroll;
}
function applyTheme(mode) {
  const root = document.documentElement;
  if (mode === 'auto') { localStorage.removeItem('theme'); root.setAttribute('data-theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); }
  else { localStorage.setItem('theme', mode); root.setAttribute('data-theme', mode); }
  if (S.tab === 'me') go('me');
}

document.addEventListener('click', (e) => {
  const ex = e.target.closest('[data-profile-exam]');
  const gl = e.target.closest('[data-profile-goal]');
  const sc = e.target.closest('[data-profile-scheme]');
  const exd = e.target.closest('[data-profile-exclude]');
  if (ex || gl || sc || exd) captureProfileFields();
  if (ex) { S._draft = changeExamType(S._draft || S.profile, ex.dataset.profileExam); openProfile(); return; }
  if (gl) { S._draft = { ...(S._draft || S.profile), dailyGoal: Number(gl.dataset.profileGoal) }; openProfile(); return; }
  if (sc) {
    if (S._draft?.scheme === sc.dataset.profileScheme) return;
    S._draft = { ...(S._draft || S.profile), scheme: sc.dataset.profileScheme, excluded: [] };
    openProfile(); return;
  }
  if (exd) {
    S._draft=toggleSubject(S._draft || S.profile,exd.dataset.profileExclude);
    openProfile(); return;
  }
  const obScheme=e.target.closest('[data-ob-scheme]');
  const obSubject=e.target.closest('[data-ob-subject]');
  if ((obScheme || obSubject) && S.ob) {
    const current=S.ob.draft;
    const next=obScheme?.dataset.obScheme;
    if (obScheme && schemeNameFor(current)!==next) S.ob.draft={...current,scheme:next,excluded:[]};
    if (obSubject) S.ob.draft=toggleSubject(current,obSubject.dataset.obSubject);
    renderOnboarding(); return;
  }
  const obExam = e.target.closest('[data-ob-exam]');
  const obProv = e.target.closest('[data-ob-province]');
  const obDate = e.target.closest('[data-ob-date]');
  const obGoal = e.target.closest('[data-ob-goal]');
  if (obExam) {
    const d = S.ob.draft;
    if (obExam.dataset.obExam !== d.examType) {
      S.ob.draft = { ...changeExamType(d,obExam.dataset.obExam), examDate:'' };
    }
    renderOnboarding(); return;
  }
  if (obProv) { S.ob.draft.province = obProv.dataset.obProvince; renderOnboarding(); return; }
  if (obDate) {
    S.ob.draft.examDate = obDate.dataset.obDate;
    S.ob.draft.examName = obDate.dataset.obName;
    renderOnboarding(); return;
  }
  if (obGoal) { S.ob.draft.dailyGoal = Number(obGoal.dataset.obGoal); renderOnboarding(); return; }
  if (e.target.closest('[data-ob-skills]')) {
    const draft = S.ob.draft;
    draft.aiKey = $('#ob-ai-key')?.value ?? '';
    draft.aiModel = $('#ob-ai-model')?.value ?? '';
    draft.skills = draft.skills === false;
    renderOnboarding(); return;
  }
  const obGw = e.target.closest('[data-ob-gw]');
  if (obGw) {
    const i = Number(obGw.dataset.obGw);
    if (i === S.ob.draft.aiGw) return;
    clearPendingKey('#ob-ai-key');
    S.ob.draft.aiKey = '';
    S.ob.aiState = null;
    S.ob.draft.aiGw = i;
    const g = AI_GATEWAYS[S.ob.draft.aiGw] || {};
    S.ob.draft.aiModel = g.model || '';
    S.ob.draft.aiBase = g.url || '';
    renderOnboarding();
    return;
  }
  if (e.target.closest('[data-ob-ai-skip]')) { try { localStorage.setItem(AI_OB_KEY, 'skip'); } catch { /* ignore */ } S.ob.aiState = null; S.ob.step = 4; renderOnboarding(); return; }
  if (e.target.closest('[data-ob-ai-next]')) { obTestAi(); return; }
  if (e.target.closest('[data-ob-next]')) {
    if (S.ob.step === 2) {
      const date = $('#ob-date');
      if (!date.checkValidity() || (date.value && (profiles.examDays(date.value) ?? -1) < 0)) {
        toast('请选择今天或以后的日期，也可以留空'); date.focus(); return;
      }
      S.ob.draft.examDate = date.value;
    }
    S.ob.step = Math.min(4, S.ob.step + 1); renderOnboarding(); return;
  }
  if (e.target.closest('[data-ob-back]')) { S.ob.aiState = null; S.ob.step = Math.max(0, S.ob.step - 1); renderOnboarding(); return; }
  if (e.target.closest('[data-ob-skip]')) {
    // 跳过只记住浏览意愿。不写入假档案，已有档案不变。
    if (!localStorage.getItem('sg_profile')) {
      try { localStorage.setItem(BROWSE_KEY,'1'); } catch { toast('空间不足，本次先浏览题库'); }
      S.browsing=true;
    }
    S.ob=null; $('#onboard').hidden=true; flushUpdPending();
    go('home');
    return;
  }
  if (e.target.closest('[data-ob-finish-skip]') || e.target.closest('[data-ob-finish]')) {
    const skipDiag = !!e.target.closest('[data-ob-finish-skip]');
    const want = S.ob.draft.skills !== false;
    saveProfile(S.ob.draft);
    S.settings.skills = want;
    saveSettings();
    S.ob = null; $('#onboard').hidden = true; flushUpdPending();
    if (want) setTimeout(() => { ensureBuiltinSkills(true).catch(() => {}); }, 1200);
    if (skipDiag) {
      try { localStorage.setItem(DIAG_SKIP_KEY, String(Date.now())); } catch { /* ignore */ }
      practiceHint('先跳过测评。随时可以在「考试 → 基础测评」里补做', 4200);
    }
    loadHome().then(() => go('home')).catch(() => go('home'));
    return;
  }
  if (e.target.closest('[data-ob-diag]')) {
    const want = S.ob.draft.skills !== false;
    saveProfile(S.ob.draft);
    S.settings.skills = want;
    saveSettings();
    S.ob = null; $('#onboard').hidden = true; flushUpdPending();
    if (want) setTimeout(() => { ensureBuiltinSkills(true).catch(() => {}); }, 1200);
    loadHome().catch(() => {}).then(() => {
      go('exam');
      setTimeout(() => { startDiag(true).catch(() => toast('测评没组出来，可以在「考试 → 基础测评」再试')); }, 400);
    });
    return;
  }
  /* AI 配置引导 */
  if (S.aiOb) {
    if (e.target.closest('[data-ai-ob-skip]')) {
      try { localStorage.setItem(AI_OB_KEY, 'skip'); } catch { /* 跳过仍然可用 */ }
      closeAiOnboard(); return;
    }
    if (e.target.closest('[data-ai-ob-next]')) { S.aiOb.step = 1; renderAiOnboard(); return; }
    if (e.target.closest('[data-ai-ob-back]')) {
      S.aiOb.request=null;
      S.aiOb.step=Math.max(0,S.aiOb.step-1);
      S.aiOb.state='idle'; renderAiOnboard(); return;
    }
    if (e.target.closest('[data-ai-ob-test]')) { aiOnboardTest(); return; }
    if (e.target.closest('[data-ai-ob-done]')) { closeAiOnboard(); toast('AI 已就绪，做题时会用到'); return; }
    const gwBtn = e.target.closest('[data-ai-ob-gw]');
    if (gwBtn) {
      const i = Number(gwBtn.dataset.aiObGw);
      if (i === S.aiOb.gw) return;
      clearPendingKey('#ai-ob-key');
      S.aiOb.key = '';
      S.aiOb.gw = i;
      S.aiOb.model = AI_GATEWAYS[i].model || '';
      S.aiOb.base = AI_GATEWAYS[i].url || '';
      renderAiOnboard();
      return;
    }
  }
  const pt = e.target.closest('[data-plan-target]');
  const pm = e.target.closest('[data-plan-min]');
  if (pt) { S.profile = { ...S.profile, targetScore: Number(pt.dataset.planTarget) }; saveProfile(S.profile); go('exam'); return; }
  if (pm) { S.profile = { ...S.profile, minutes: Number(pm.dataset.planMin) }; saveProfile(S.profile); go('exam'); return; }
  if (e.target.closest('[data-act="profile-save"]')) {
    captureProfileFields();
    const p = S._draft || S.profile;
    const saved = {...p, examName:(p.examName || '').trim() || p.examType+'备考'};
    saveProfile(saved);
    S._draft = null;
    closeSheet(); loadHome().then(() => go('home')).catch(() => go('home'));
  }
});


/* ---------- 首次引导 ---------- */
const OB_DATES = {
  '公务员': [{ name: '2027 国考', date: '2026-11-29' }, { name: '2026 山东省考', date: '2026-12-20' }, { name: '2027 省考联考', date: '2027-03-21' }],
  '事业编': [{ name: '2027 事业单位联考', date: '2027-03-15' }, { name: '2026 山东事业单位统考', date: '2026-12-06' }],
  '三支一扶': [{ name: '2027 三支一扶', date: '2027-05-15' }],
};
// 题库里 31 个省都有卷（联考卷覆盖十几省，另有省属/市属单独招考），
// 之前只列了 12 个，陕西、山西、江西、辽宁这些考生在引导页选不到自己的省份。
const PROVINCES = [
  '全国',
  '北京', '天津', '上海', '重庆',
  '河北', '山西', '辽宁', '吉林', '黑龙江',
  '江苏', '浙江', '安徽', '福建', '江西', '山东',
  '河南', '湖北', '湖南', '广东', '海南',
  '四川', '贵州', '云南', '陕西', '甘肃', '青海',
  '内蒙古', '广西', '西藏', '宁夏', '新疆',
];
function openOnboarding() {
  // 仅用作表单草稿，用户确认后才创建档案。
  S.ob = { step: 0, draft: { examType: '事业编', province: '浙江', examName: '事业编备考', examDate: '', dailyGoal: 20, targetScore: 70, minutes: 90, skills: true, aiGw: 0, aiKey: '', aiModel: (AI_GATEWAYS[0] || {}).model || '', aiBase: (AI_GATEWAYS[0] || {}).url || '' } };
  renderOnboarding();
}
function renderOnboarding() {
  const ob = S.ob; const d = ob.draft; const el = $('#onboard'); el.hidden = false;
  const top=el.dataset.step===String(ob.step)?el.querySelector('.ob-body')?.scrollTop||0:0;
  el.dataset.step=String(ob.step);
  const dates = (OB_DATES[d.examType] || []).filter(x => (profiles.examDays(x.date) ?? -1) >= 0);
  if (ob.step === 0) {
    el.innerHTML = `<div class="ob-body"><div class="ob-kicker">第一次见面</div><div class="ob-title">你准备考什么？</div><div class="ob-sub">选好方向，题库、试卷和推荐都会跟着变</div><div class="ob-cards">${['公务员', '事业编', '三支一扶'].map((x) => `<button class="ob-card ${d.examType === x ? 'active' : ''}" data-ob-exam="${x}"><b>${x}</b><span>${x === '公务员' ? '国考 / 省考' : x === '事业编' ? '职测 / 综应 / 公基' : '公基 / 职测'}</span></button>`).join('')}</div></div><div class="ob-foot"><button class="btn btn-ghost" data-ob-skip>先随便逛逛</button><button class="btn btn-primary" data-ob-next>下一步</button></div>`;
  } else if (ob.step === 1) {
    el.innerHTML = `<div class="ob-body"><div class="ob-kicker">第 2 步 / 共 5 步</div><div class="ob-title">目标省份</div><div class="ob-sub">省考、事业单位统考的卷子按省份区分</div><div class="ob-grid">${PROVINCES.map((x) => `<button class="ob-chip ${d.province === x ? 'active' : ''}" data-ob-province="${x}">${x}</button>`).join('')}</div></div><div class="ob-foot"><button class="btn btn-ghost" data-ob-back>上一步</button><button class="btn btn-primary" data-ob-next>下一步</button></div>`;
  } else if (ob.step === 2) {
    const today = new Date();
    const min = [today.getFullYear(),String(today.getMonth()+1).padStart(2,'0'),String(today.getDate()).padStart(2,'0')].join('-');
    el.innerHTML = `<div class="ob-body">
      <div class="ob-kicker">第 3 步 / 共 5 步 · ${esc(d.examType)} · ${esc(d.province)}</div><div class="ob-title">这次准备练什么？</div>
      <div class="ob-sub">按报考公告选择组合，之后可以随时调整。</div>
      ${planOptions(d,true)}
      ${planSubjects(d).every(([s])=>writingSubject(s))?'':`<div class="ob-label">每日目标</div>
      <div class="ob-grid four">${[15,20,30,50].map(n => `<button class="ob-chip ${d.dailyGoal === n ? 'active' : ''}" data-ob-goal="${n}" aria-pressed="${d.dailyGoal===n}">${n} 题</button>`).join('')}</div>`}
      <label class="ob-label" style="display:block" for="ob-date">考试日期（选填）</label>
      <input class="field" type="date" id="ob-date" min="${min}" value="${esc(d.examDate || '')}">
      <div class="ob-hint">日期还没定可以留空。之后可在「我的」顶部点「编辑档案」补上，首页会显示倒计时。</div>
      ${dates.length ? `<div class="ob-label">参考日期 · 请以考试公告为准</div><div class="ob-list">${dates.map(x =>
        `<button class="ob-row ${d.examDate === x.date && d.examName === x.name ? 'active' : ''}" data-ob-date="${x.date}" data-ob-name="${esc(x.name)}"><span>${esc(x.name)}</span><span class="muted">${x.date}</span></button>`).join('')}</div>` : ''}
    </div><div class="ob-foot"><button class="btn btn-ghost" data-ob-back>上一步</button><button class="btn btn-primary" data-ob-next>下一步</button></div>`;
  } else if (ob.step === 3) {
    const gw = AI_GATEWAYS[d.aiGw] || AI_GATEWAYS[0];
    const st = ob.aiState || {};
    const testing = st.status === 'testing';
    const stateHtml = st.status === 'ok'
      ? `<div class="ob-ai-state ok">✓ 连接成功，Key 已保存</div>`
      : st.status === 'fail'
        ? `<div class="ob-ai-state fail">✕ 没通：${esc(st.msg || '检查 Key / 模型名 / 网络')}<br><span class="muted">可以改完再试，或点左下角「先跳过」</span></div>`
        : '';
    el.innerHTML = `<div class="ob-body"><div class="ob-kicker">第 4 步 / 共 5 步 · 可跳过</div><div class="ob-title">AI 辅助学习</div><div class="ob-sub">刷题、看已有解析和统计都可以离线使用。</div>
      <div class="ob-flag">需要 AI 讲题、批改或学情分析时，可以使用自己的密钥连接服务商。相关内容将发送给所选服务商，可能产生费用。也可稍后在「我的 → AI 设置」中配置。</div>
      <div class="ob-list">${AI_GATEWAYS.map((x, i) => `<button class="ob-row ${d.aiGw === i ? 'active' : ''}" data-ob-gw="${i}"><span>${esc(x.label)}${x.tip ? `<br><span class="muted" style="font-size:12px">${esc(x.tip)}</span>` : ''}</span><span class="muted">${d.aiGw === i ? '已选' : ''}</span></button>`).join('')}</div>
      <div class="ob-label">API Key <span class="ob-req">必填</span></div>
      <input class="field ${st.status === 'fail' ? 'field-bad' : ''}" id="ob-ai-key" type="password" value="${esc(d.aiKey || '')}" placeholder="粘贴 Key，一般以 sk- 开头">
      <div class="ob-label">模型</div>
      <input class="field" id="ob-ai-model" value="${esc(d.aiModel || gw.model || '')}" placeholder="例如 deepseek-chat">
      ${stateHtml}
      <div class="ob-label">内置技能</div>
      <button class="ob-row ${d.skills !== false ? 'active' : ''}" data-ob-skills><span>申论批改 · 花生十三</span><span class="muted">${d.skills !== false ? '默认开启' : '已关闭'}</span></button>
      <div class="ob-hint">技能是给 AI 用的答题规范，不配 Key 也能先装着；配了就直接生效。随时可在「我的 → AI 设置」改。</div></div>
    <div class="ob-foot"><button class="btn btn-ghost" data-ob-ai-skip>先跳过</button><button class="btn btn-primary" data-ob-ai-next ${testing ? 'disabled' : ''}>${testing ? '测试中…' : '测试并下一步'}</button></div>`;
  } else if (planSubjects(d).every(([name])=>writingSubject(name))) {
    el.innerHTML=`<div class="ob-body"><div class="ob-kicker">第 5 步 / 共 5 步</div><div class="ob-title">从一份材料开始</div>
      <div class="ob-sub">主观题无需客观题测评，之后可随时调整考试组合。</div>${planOptions(d,true)}
      </div><div class="ob-foot"><button class="btn btn-ghost" data-ob-back>上一步</button><button class="btn btn-primary" data-ob-finish>确认计划</button></div>`;
  } else {
    el.innerHTML = `<div class="ob-body"><div class="ob-kicker">第 5 步 / 共 5 步 · 可跳过</div><div class="ob-title">先做个基础测评？</div><div class="ob-sub">六个模块各抽几道题，约 25 分钟。测完不用自己判断强弱 —— 每日任务会先补错得多的那几块。</div>
      <div class="ob-ai-list">
        <div class="ob-ai-row"><b>测什么</b><span>六个模块各 6 题，由易到难</span></div>
        <div class="ob-ai-row"><b>测完给你</b><span>模块强弱排序 + 最该补的考点</span></div>
        <div class="ob-ai-row"><b>有什么用</b><span>新装的头几天没有做题记录，先有它，推题才不是瞎抽</span></div>
      </div>
      <div class="ob-hint">跳过的后果只是头几天推题更随机；随时可以在「考试 → 基础测评」里补做。</div></div><div class="ob-foot"><button class="btn btn-ghost" data-ob-finish-skip>先跳过</button><button class="btn btn-primary" data-ob-diag>开始测评</button></div>`;
  }
  if (top) el.querySelector('.ob-body').scrollTop=top;
}

/* ---------- AI 配置引导 ---------- */
const AI_OB_KEY = 'sg_ai_onboard';

async function maybeAiOnboard(entry) {
  // 用户可能已返回或切换页签。打开前再确认入口仍在，不能用迟到响应覆盖其他页面。
  const available=()=>!document.hidden && !S.practice.open && !S.dailyBusy && !$('.diag-load') &&
    $('#sheet')?.hidden && $('#practice')?.hidden && $('#onboard')?.hidden &&
    (entry ? entry.isConnected && S.tab==='me' && S.meView==='ai'
      : S.tab==='home' && !S.userNav && !S.browsing && !localStorage.getItem(AI_OB_KEY));
  if (!available()) return;
  try {
    const agents = await api('/api/ai/agents');
    if (!available()) return;
    S.agents = agents || [];
    // 引导会批量配置同一服务商的模型。已有密钥（包括停用的模型）只走原来的单项编辑。
    if (S.agents.some(a=>a.api_key_masked)) {
      if (entry) { go('me'); toast('已配置过密钥，请在模型列表中编辑'); }
      return;
    }
    openAiOnboard();
  } catch { if (entry && available()) toast('暂时无法读取配置，请稍后重试'); }
}

function closeAiOnboard() {
  S.aiOb = null;
  const panel=$('#onboard');
  panel.hidden=true;
  panel.replaceChildren();
  if (S.tab==='me' && S.meView==='ai') openAi();
}

function openAiOnboard() {
  S.aiOb = { step: 0, gw: 0, key: '', model: AI_GATEWAYS[0].model, base: AI_GATEWAYS[0].url, state: 'idle', msg: '' };
  renderAiOnboard();
}

function renderAiOnboard() {
  const ob = S.aiOb;
  if (!ob) return;
  const el = $('#onboard');
  const g = AI_GATEWAYS[ob.gw] || AI_GATEWAYS[0];
  el.hidden = false;
  if (ob.step === 0) {
    el.innerHTML = `<div class="ob-body">
      <div class="ob-kicker">可跳过</div>
      <div class="ob-title">让 AI 讲清楚每道错题</div>
      <div class="ob-sub">上岸里有几处 AI 能力，接上你自己的大模型 Key 才会真正生效。</div>
      <div class="ob-ai-list">
        <div class="ob-ai-row"><b>讲题</b><span>做完题看不懂解析，让它换个说法讲一遍</span></div>
        <div class="ob-ai-row"><b>申论批改</b><span>写完大作文，按采分点逐条给分</span></div>
        <div class="ob-ai-row"><b>生成计划</b><span>按基础、目标分、备考天数排四阶段计划</span></div>
      </div>
      <div class="ob-hint">AI 为可选功能。使用时会向所选服务商发送请求，可能产生费用。离线练习无需配置。</div>
    </div>
    <div class="ob-foot"><button class="btn btn-ghost" data-ai-ob-skip>先跳过</button><button class="btn btn-primary" data-ai-ob-next>去配置</button></div>`;
  } else if (ob.step === 1) {
    el.innerHTML = `<div class="ob-body">
      <div class="ob-kicker">第 1 步 / 共 2 步</div>
      <div class="ob-title">选一个服务商</div>
      <div class="ob-sub">AI 服务需要联网，费用以服务商为准。</div>
      <div class="ob-flag">请输入与所选服务商匹配的密钥。可以先跳过，离线练习和统计照常可用。</div>
      <div class="ob-list">${AI_GATEWAYS.map((x, i) => `<button class="ob-row ${ob.gw === i ? 'active' : ''}" data-ai-ob-gw="${i}"><span>${esc(x.label)}${x.tip ? `<br><span class="muted" style="font-size:12px">${esc(x.tip)}</span>` : ''}</span><span class="muted">${ob.gw === i ? '已选' : ''}</span></button>`).join('')}</div>
      <div class="ob-label">API Key <span class="ob-req">必填</span></div>
      <input class="field" id="ai-ob-key" type="password" value="${esc(ob.key)}" placeholder="粘贴 Key，一般以 sk- 开头">
      ${g.signup ? `<div class="ob-hint">还没有？去 <a href="${esc(g.signup)}" target="_blank" class="link">${esc(g.label)} 控制台</a> 建一个。</div>` : ''}
      <div class="ob-label">模型</div>
      <input class="field" id="ai-ob-model" value="${esc(ob.model)}" placeholder="例如 deepseek-chat">
      <div class="ob-label">接口地址（一般不用改）</div>
      <input class="field" id="ai-ob-base" value="${esc(ob.base || g.url)}" placeholder="https://api.deepseek.com/v1">
      <div class="ob-hint">默认填好的是 ${esc(g.label)} 官方地址；用中转/代理时改成你自己的。</div>
    </div>
    <div class="ob-foot"><button class="btn btn-ghost" data-ai-ob-skip>跳过</button><button class="btn btn-ghost" data-ai-ob-back>上一步</button><button class="btn btn-primary" data-ai-ob-test>测试并下一步</button></div>`;
  } else {
    const ok = ob.state === 'ok';
    const testing = ob.state === 'testing';
    el.innerHTML = `<div class="ob-body">
      <div class="ob-kicker">第 2 步 / 共 2 步</div>
      <div class="ob-title">${testing ? '正在测试连接…' : ok ? '接通了' : '没连上'}</div>
      <div class="ob-sub">${testing ? '发一条最短的消息，看模型是否应答。' : ok ? `${esc(g.label)} · ${esc(ob.model)} 已经就绪。` : '检查 Key 是否正确、账户是否有余额、网络是否能访问这个服务。'}</div>
      ${testing ? '<div class="spinner"></div>' : ''}
      ${ob.state === 'fail' ? `<div class="card" style="border-color:#e5484d"><div class="card-sub" style="margin:0">${esc(humanAiError(ob.msg))}</div>${ob.msg && ob.msg !== humanAiError(ob.msg) ? `<div class="card-sub" style="margin:8px 0 0;opacity:.6;font-size:12px">原始信息：${esc(String(ob.msg).slice(0, 300))}</div>` : ''}</div>` : ''}
      ${ok && ob.reply ? `<div class="card"><div class="card-sub" style="margin:0">模型回复：${esc(ob.reply)}</div></div>` : ''}
      ${ok ? `<div class="card"><div class="card-sub" style="margin:0">想换模型或改 Key，随时到「我的 → AI 设置」。</div></div>` : ''}
    </div>
    <div class="ob-foot">${ok ? '<button class="btn btn-primary btn-block" data-ai-ob-done>开始使用</button>' : testing ? '<span></span>' : '<button class="btn btn-ghost" data-ai-ob-skip>先跳过</button><button class="btn btn-ghost" data-ai-ob-back>返回修改</button><button class="btn btn-primary" data-ai-ob-test>再试一次</button>'}</div>`;
  }
}

function humanAiError(msg) {
  const m = String(msg || '');
  const st = (m.match(/API 错误 (\d+)/) || [])[1];
  if (st === '401' || st === '403') return `这个 Key 被服务商拒绝了（${st}）。检查是否复制完整、有没有过期。`;
  if (st === '402' || st === '550') return `Key 有效，但账户余额不足（${st}）。去服务商后台充值后再试。`;
  if (st === '429') return '请求太频繁被限流（429），等一会儿再试。';
  if (st && /^5\d\d$/.test(st)) return `服务商那边出错了（${st}），稍后重试。`;
  if (m.includes('网络请求失败')) return '连不上这个服务。确认手机能正常访问该域名（部分服务商需要代理）。';
  if (!m) return '未知错误';
  return m.slice(0, 200);
}

async function obSaveAi() {
  const d = S.ob && S.ob.draft;
  if (!d) return;
  d.aiKey = ($('#ob-ai-key')?.value || d.aiKey || '').trim();
  d.aiModel = ($('#ob-ai-model')?.value || d.aiModel || '').trim();
  const g = AI_GATEWAYS[d.aiGw] || AI_GATEWAYS[0];
  d.aiBase = d.aiBase || g.url || '';
  // 没填 Key 就当跳过，不打扰
  if (!d.aiKey) return;
  const ids = (g.agents && g.agents.length) ? g.agents.slice() : ((S.agents || []).map((a) => a.id).filter((x) => x != null));
  const idList = ids.length ? ids : [1];
  const base = String(d.aiBase || g.url || '').replace(/\/+$/, '');
  let ok = 0;
  try {
    if (window.__LOCAL_API_PROMISE__) { try { await window.__LOCAL_API_PROMISE__; } catch { /* ignore */ } }
    for (const id of idList) {
      try {
        await api(`/api/ai/agents/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base_url: base, model: d.aiModel, api_key: d.aiKey }) });
        ok += 1;
      } catch { /* 跳过不存在的 id */ }
    }
  } catch { /* ignore */ }
  if (ok) { try { localStorage.setItem(AI_OB_KEY, 'done'); } catch { /* ignore */ } toast('AI 已保存，做题时会用到'); }
  else toast('Key 没写进去，稍后可以到「我的 → AI 设置」再配');
}

/** 引导页第 4 步：保存 → 真发一次请求 → 通了才进下一步 */
async function obTestAi() {
  const ob = S.ob; const d = ob && ob.draft;
  if (!d || ob.aiState?.status === 'testing') return;
  d.aiKey = ($('#ob-ai-key')?.value ?? d.aiKey ?? '').trim();
  d.aiModel = ($('#ob-ai-model')?.value ?? d.aiModel ?? '').trim();
  const g = AI_GATEWAYS[d.aiGw] || AI_GATEWAYS[0];
  const base = String(d.aiBase || g.url || '').replace(/\/+$/, '');
  if (!d.aiKey) {
    ob.aiState = { status: 'fail', msg: '先把 API Key 填上，或者点「先跳过」' };
    renderOnboarding();
    $('#ob-ai-key')?.focus();
    return;
  }
  if (!d.aiModel) {
    ob.aiState = { status: 'fail', msg: '模型名没填' };
    renderOnboarding();
    return;
  }
  const request = ob.aiState = { status: 'testing' };
  const current = () => S.ob === ob && ob.step === 3 && ob.aiState === request;
  renderOnboarding();
  try {
    if (window.__LOCAL_API_PROMISE__) { try { await window.__LOCAL_API_PROMISE__; } catch { /* ignore */ } }
    const ids = (g.agents && g.agents.length) ? g.agents.slice() : ((S.agents || []).map((a) => a.id).filter((x) => x != null));
    const idList = ids.length ? ids : [1];
    let okCount = 0;
    let lastErr = '';
    for (const id of idList) {
      if (!current()) return;
      try {
        await api(`/api/ai/agents/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base_url: base, model: d.aiModel, api_key: d.aiKey }),
        });
      } catch (err) {
        lastErr = String(err?.message || err);
        continue; // 写入失败，不能用旧配置冒充这次的测试结果。
      }
      if (!current()) return;
      try {
        const r = await api(`/api/ai/agents/${id}/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: '只回复两个字：收到' }),
        });
        if (r && !r.error && (r.content || r.text || r.reply)) { okCount += 1; break; }
        lastErr = (r && r.error) || '返回内容为空';
      } catch (err) {
        lastErr = String((err && err.message) || err);
      }
    }
    if (!current()) return;
    if (okCount) {
      try { localStorage.setItem(AI_OB_KEY, 'done'); } catch { /* ignore */ }
      const done = ob.aiState = { status: 'ok' };
      renderOnboarding();
      setTimeout(() => { if (S.ob === ob && ob.step === 3 && ob.aiState === done) { ob.step = 4; renderOnboarding(); } }, 600);
    } else {
      ob.aiState = { status: 'fail', msg: humanAiError(lastErr) };
      renderOnboarding();
    }
  } catch (err) {
    if (!current()) return;
    ob.aiState = { status: 'fail', msg: humanAiError(String((err && err.message) || err)) };
    renderOnboarding();
  }
}

/** Key 没填时：滚到输入框中间 + 抖两下 + 红字提示 */
function flashObKey(msg) {
  const el = $('#ai-ob-key');
  if (!el) { toast(msg); return; }
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('field-bad');
  void el.offsetWidth;
  el.classList.add('field-bad');
  try { el.focus({ preventScroll: true }); } catch { el.focus(); }
  let tip = document.getElementById('ai-ob-key-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'ai-ob-key-tip';
    tip.className = 'ob-err';
    el.insertAdjacentElement('afterend', tip);
  }
  tip.textContent = msg;
  setTimeout(() => { if (tip && tip.parentNode) tip.remove(); }, 6000);
}

async function aiOnboardTest() {
  const ob = S.aiOb;
  if (!ob || ob.state === 'testing') return;
  const request = ob.request = {};
  const current = () => S.aiOb === ob && ob.request === request;
  const keyEl = $('#ai-ob-key');
  const modelEl = $('#ai-ob-model');
  const baseEl = $('#ai-ob-base');
  if (keyEl) ob.key = keyEl.value.trim();
  if (modelEl) ob.model = modelEl.value.trim();
  if (baseEl) ob.base = baseEl.value.trim();
  const g = AI_GATEWAYS[ob.gw];
  const baseUrl = (ob.base || g.url || '').replace(/\/+$/, '');
  if (!ob.key) { flashObKey('这里必须填 Key：粘贴 sk- 开头的那一串'); return; }
  if (!ob.model) { toast('先填模型名'); return; }
  if (!/^https?:\/\//i.test(baseUrl)) { toast('接口地址要以 http(s):// 开头'); return; }
  ob.step = 2; ob.state = 'testing'; ob.msg = '';
  renderAiOnboard();
  try {
    // 等本地 API（含 CapacitorHttp 注入）就绪再发请求。
    // bootstrap 若未完成，直接用原生 fetch 可能会被 WebView 的 CORS 拦截。
    if (window.__LOCAL_API_PROMISE__) { try { await window.__LOCAL_API_PROMISE__; } catch { /* ignore */ } }
    // 关键：一个服务商的 Key 要写进「所有用这个服务商的智能体」。
    // 之前取 S.agents[0]，顺序不保证是 id=1，可能把 DeepSeek 的 Key 写进了智谱的智能体，
    // 然后拿智谱地址 + DeepSeek Key 去测，必然失败 —— 这就是引导页死活过不去、进设置页却没事的原因。
    const ids = (g.agents && g.agents.length) ? g.agents.slice()
      : ((S.agents || []).map((a) => a.id).filter((x) => x != null));
    const idList = ids.length ? ids : [1];
    let okId = null;
    for (const id of idList) {
      if (!current()) return;
      try {
        await api(`/api/ai/agents/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base_url: baseUrl, model: ob.model, api_key: ob.key }),
        });
        if (okId == null) okId = id;
      } catch { /* 某个 id 不存在就跳过 */ }
    }
    if (!current()) return;
    if (okId == null) { ob.state = 'fail'; ob.msg = '没有可写入的智能体'; renderAiOnboard(); return; }
    const r = await api(`/api/ai/agents/${okId}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '只回复两个字：可用' }),
    });
    if (!current()) return;
    if (r && r.ok && r.content) { ob.state = 'ok'; ob.reply = String(r.content).slice(0, 120); localStorage.setItem(AI_OB_KEY, 'done'); }
    else { ob.state = 'fail'; ob.msg = humanAiError(r?.error || '模型没有返回内容'); }
  } catch (e) { if (!current()) return; ob.state = 'fail'; ob.msg = humanAiError(e.message); }
  renderAiOnboard();
}

/* ---------- 启动 ---------- */
async function ensureReviewBackfill() {
  if (localStorage.getItem('sg_review_backfilled')) return;
  const d = await api('/api/records/wrong?limit=300');
  const m = loadReviewState();
  for (const it of (d.list || d || [])) {
    const id = it.questionId || it.question_id || it.id;
    if (id != null && it.available!==false && !m[id]) m[id] = { paperId:it.paperId||null, level: 1, next: Date.now() + 86400000, wrong: 1, streak: 0, mastered: false };
  }
  saveReviewState(m);
  localStorage.setItem('sg_review_backfilled', '1');
}

/* ---------- 安卓物理返回键 ---------- */
/**
 * 按优先级逐层后退：弹层 → 练习/考试 → 我的子页 → 非首页 tab → 首页（返回 false 交给系统退出）
 * 之前完全没监听，返回键会直接从任何页面退出 App。
 */
/* ---------- 返回：记住「从哪来」，别把用户丢到不相干的地方 ---------- */
// 这些动作会把用户带到下一层页面，点之前记一下当前位置
const NAV_DOWN = new Set([
  'keypoints', 'search', 'papers', 'politics', 'stats', 'report', 'ai', 'backup',
  'plan', 'smart-paper', 'exam', 'library-exam', 'search-open', 'paper', 'politics-detail',
]);

// 打开子页前调用，记下当前层级
function rememberFrom() {
  S.from = { tab: S.tab, libView: (S.lib && S.lib.view) || 'subjects', meView: S.meView || 'main' };
}

// 各页「‹」统一走这里：优先回来源，其次回兜底 tab
function goBackSmart(fallback) {
  const f = S.from;
  S.from = null;
  // 这些标记会让 renderXxx() 继续渲染子页，返回前必须清掉
  S.planView = false;
  S.examResult = null;
  S.examPapers = false;
  if (f && f.tab) {
    S.tab = f.tab;
    if (S.lib) S.lib.view = f.libView || 'subjects';
    S.meView = f.meView || 'main';
    go(f.tab);
    return;
  }
  // 没有 from 时：先把「我的」子页与题库子页状态复位，否则 go('me') 会继续渲染同一个子页 → 看起来返回失效
  if (S.tab === 'me') S.meView = 'main';
  if (S.tab === 'library' && S.lib) S.lib.view = 'subjects';
  const t = fallback || 'home';
  S.tab = t;
  go(t);
}

function handleAndroidBack() {
  if (examSubmitting) return true;
  if (S.aiOb && !$('#onboard').hidden) { closeAiOnboard(); return true; }
  const preview = $('#img-view.on');
  if (preview) { preview.classList.remove('on'); return true; }
  const sh = $('#sheet');
  if (sh && !sh.hidden) { closeSheet(); return true; }
  if (S.practice && S.practice.open) return leavePractice();
  if (S.from) { goBackSmart(S.tab); return true; }
  if (S.tab === 'me' && S.meView && S.meView !== 'main') { S.meView = 'main'; go('me'); return true; }
  if (S.tab === 'library' && S.lib && S.lib.view && S.lib.view !== 'subjects') { S.lib.view = 'subjects'; go('library'); return true; }
  if (S.examResult) { S.examResult = null; go('exam'); return true; }
  if (S.planView) { S.planView = false; go('exam'); return true; }
  if (S.tab !== 'home') { go('home'); return true; }
  return false;   // 首页：交给系统退出
}

/* ---------- 用户偏好（即时判定 / 字号） ---------- */
const SETTINGS_KEY = 'sg_settings_v1';
const DEF_SETTINGS = { instant: true, fs: 'm', autoNext: true, recite: false, dropFixed: true, skills: true };
function loadSettings() {
  try { return Object.assign({}, DEF_SETTINGS, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); }
  catch { return Object.assign({}, DEF_SETTINGS); }
}
function saveSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(S.settings)); } catch { /* ignore */ } }
function applyFontSize(mode) {
  const m = ['s', 'm', 'l'].includes(mode) ? mode : 'm';
  S.settings.fs = m;
  document.documentElement.dataset.fs = m;
  saveSettings();
}
/* 左右滑动切题：地铁上一只手拿手机时比点按钮舒服 */
function bindSwipe() {
  const body = $('#p-body');
  if (!body || body.dataset.swipe) return;
  body.dataset.swipe = '1';
  let x0 = NaN; let y0 = 0; let t0 = 0;
  body.addEventListener('touchcancel',()=>{x0=NaN}, {passive:true});
  body.addEventListener('touchstart', (e) => {
    x0=NaN;
    if (e.touches.length !== 1 || S.practice.checking) return;
    // 图片/宽表格上按下就不当切题手势：图形推理的大图、资料分析的宽表要横向拖才能看全，
    // 以前一拖就跳题，等于「看不了图」。
    const t = e.target;
    if (t && t.closest && t.closest('img, .q-figure, table, .table-wrap, .q-src-none, input, textarea, [contenteditable], .material-tabs')) { x0 = NaN; return; }
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now();
  }, { passive: true });
  body.addEventListener('touchend', (e) => {
    if (!S.practice.open || !$('#sheet').hidden || S.practice.checking || Number.isNaN(x0)) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - x0; const dy = t.clientY - y0;
    if (Date.now() - t0 > 700) return;                       // 长按不算滑
    if (Math.abs(dx) < 70) return;                           // 位移太小不触发
    if (Math.abs(dy) > Math.abs(dx) * 1.4) return;            // 上下滚材料不算
    x0=NaN;
    if (dx<0 && S.practice.idx===S.practice.qs.length-1) {
      pauseAutoNext();
      practiceHint(S.practice.exam?'已到最后一题，点「交卷」提交':'已到最后一题，练习尚未结束');
      return;
    }
    if (dx < 0) nextQuestion(); else prevQuestion();
  }, { passive: true });
  // 题干/材料里的图点一下放大：手机屏上横排的图形推理选项经常挤成一条线
  body.addEventListener('click', (e) => {
    const im = e.target.closest && e.target.closest('.q-stem img, .q-material-body img');
    if (!im || !im.src) return;
    e.preventDefault();
    openImageView(im.src);
  });
}
function openImageView(src) {
  let el = document.getElementById('img-view');
  if (!el) {
    el = document.createElement('div');
    el.id = 'img-view';
    el.innerHTML = '<img alt="题目图片"><button class="iv-close" aria-label="关闭">✕</button><div class="iv-tip">点图切换「适应屏幕 / 原始大小」· 双指可缩放</div>';
    document.body.appendChild(el);
    el.addEventListener('click', (ev) => {
      if (ev.target.classList.contains('iv-close')) { el.classList.remove('on'); return; }
      if (ev.target.tagName === 'IMG') { el.classList.toggle('actual'); return; }
      el.classList.remove('on');
    });
  }
  el.classList.remove('actual');
  el.querySelector('img').src = src;
  el.classList.add('on');
}
function bindAndroidBack() {
  // 暴露给原生层：MainActivity 的返回回调会调用它，返回 "handled" 表示已消费
  window.__handleBack = () => (handleAndroidBack() ? 'handled' : 'pass');
  const App = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (!App || typeof App.addListener !== 'function') return;
  App.addListener('backButton', () => {
    if (handleAndroidBack() === false) {
      try { App.exitApp(); } catch { /* ignore */ }
    }
  });
}

function showStartupProblem() {
  const native=!!window.__LOCAL_API_PROMISE__;
  try {window.AndroidSplash?.hide();}catch{/* 可继续操作网页 */}
  $('#boot-splash')?.remove();
  $('#onboard').hidden=true;
  $('#practice').hidden=true;
  document.querySelectorAll('nav').forEach(nav=>{nav.hidden=true;nav.style.display='none';});
  closeSheet();
  $('#view').innerHTML=`<div class="card" style="margin:28px 16px;padding:22px">
    <h2>暂时无法打开题库</h2>
    <p style="line-height:1.7">${native?'请检查可用存储空间，关闭后重试。请勿清除应用数据或卸载上岸。您也可以尝试先导出本机学习记录。':'请检查本机服务是否已启动，然后重试。'}</p>
    <button class="btn btn-primary btn-block" id="retry-open">重新打开</button>
    ${native?'<button class="btn btn-block" id="rescue-backup">导出学习备份</button>':''}
    <p id="boot-notice" role="status" class="card-sub"></p></div>`;
  $('#retry-open').onclick=()=>location.reload();
  const rescue=$('#rescue-backup');
  if(rescue)rescue.onclick=async()=>{
    rescue.disabled=true;
    const notice=$('#boot-notice');
    notice.textContent='正在核对本机记录…';
    try {
      const [backup,{createIdbStore}]=await Promise.all([import('../backup.js'),import('../idb-store.js')]);
      const store=window.__LOCAL_STORE__||createIdbStore();
      await backup.recoverInterruptedImport(store);
      const result=await backup.exportBackup(store,{includeImages:true,includeKeys:false});
      notice.textContent=result.shared||result.downloaded?'已发起导出，请确认文件保存成功。':'未能打开系统分享，请重试。';
    }catch{notice.textContent='未确认备份成功，请保留应用数据，稍后重试。';}
    finally{rescue.disabled=false;}
  };
}

// 自动备份要读取全部学习记录。答题、交卷时只保留请求，退出练习后再运行。
let backupDue = false, backupTimer;
function scheduleWeeklyBackup(delay = 250) {
  backupDue = true;
  clearTimeout(backupTimer);
  backupTimer = setTimeout(async () => {
    const store = window.__LOCAL_STORE__;
    if (!store || document.visibilityState !== 'visible' || S.practice.open || examSubmitting) return;
    try {
      const mod = await import('../backup.js');
      if (document.visibilityState !== 'visible' || S.practice.open || examSubmitting) return;
      backupDue = false;
      await mod.maybeAutoBackup(store);
    } catch {
      console.warn('自动备份未完成，将在下次进入前台时重试');
    }
  }, delay);
}
function resumeWeeklyBackup() {
  if (backupDue) scheduleWeeklyBackup();
}

(async function boot() {
  const T0 = performance.now();
  const [timing,gradingModule,media,feedbackUi,index,profileModule,reader,settingsUi]=await Promise.all([
    import('../lib/practice-state.js'),import('../lib/grading.js'),import('../lib/image-assets.js'),import('../lib/feedback-ui.js'),
    fetch('image-index.json').then(r=>r.ok?r.json():{}).catch(()=>({})),
    import('../lib/study-profile.js'),import('../lib/material-reader.js'),import('../lib/practice-settings.js'),
  ]);
  preferences=settingsUi;
  materials=reader.createMaterialReader({api,esc,safeHtml});
  materialText=reader.displayText;
  profiles = profileModule;
  const storedProfile=loadProfile();
  S.profile = storedProfile || DEFAULT_PROFILE;
  S.browsing = !storedProfile && localStorage.getItem(BROWSE_KEY)==='1';
  practiceState=timing;grading=gradingModule;
  feedback=feedbackUi.createFeedback({sheet,closeSheet,toast,esc});
  questionHtml=media.questionHtml;
  images=media.createImageResolver(index);
  if(window.__LOCAL_API_PROMISE__)window.__LOCAL_API_PROMISE__.then(()=>{
    if(window.__LOCAL_IMAGES__)images=media.createImageResolver(index,window.__LOCAL_IMAGES__);
  }).catch(()=>{});
  // 启动耗时打点：logcat 里 grep "boot" 就能看到每一段花了多久
  const mark = (k) => { try { const t = Math.round(performance.now() - T0); (window.__BOOT__ = window.__BOOT__ || []).push([k, t]); console.log('[boot]', k, t + 'ms'); } catch { /* ignore */ } };
  mark('start');
  const saved = localStorage.getItem('theme');
  document.documentElement.setAttribute('data-theme', saved || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  S.plan = loadPlan();
  S.settings = loadSettings();
  S.diag = loadDiag();
  applyFontSize(S.settings.fs);

  // 先用上一次的首屏数字直出，不等任何桥、不发任何请求。
  // 这一步只读 localStorage + 渲染，实测 50ms 量级；放在这里，
  // 启动图就能在第一帧之后立刻撤掉，而不是等 __LOCAL_API_PROMISE__ 解析完（那要 1.9 秒）。
  try {
    const snap = JSON.parse(localStorage.getItem('sg_home_snap') || 'null');
    if (snap && snap.stats && localStorage.getItem('sg_profile')) {
      S.stats = snap.stats;
      if (Array.isArray(snap.subjects) && snap.subjects.length) S.subjects = snap.subjects;
      go('home');
      mark('snap-paint');
      // 首屏一出来就撤启动图，不让用户对着图标等
      try { if (window.AndroidSplash) window.AndroidSplash.hide(); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }

  // 等 local-bootstrap 装好 fetch / NativeDB 桥再发请求。
  // 不等的话第一轮 api() 会打空，Promise.all 直接 reject，
  // renderHome 拿着空数据渲染出一片白，看起来就是「白屏三四秒」。
  if (window.__LOCAL_API_PROMISE__) {
    try { await window.__LOCAL_API_PROMISE__; } catch { showStartupProblem();return; }
  }
  mark('bridge-ready');
  // 0.7 实验版：能力引擎首次使用前把历史作答回放一遍（正式版没有这个对象，直接跳过）
  if (window.__ENGINE_ON__ && window.__ENGINE2__) {
    window.__ENGINE2__.ensure().then((k) => { if (k) console.info('[engine2] 回放历史作答', k, '条'); }).catch(() => {});
  }

  // 离线目录由 local-bootstrap 在汇总历史之前读取，本地服务自行按当前数据库计算。

  // 首屏只等最少的数据。错题回填和摊平都能挪到后台，
  // 它们要读几百条记录，卡在前面会让白屏多两三秒。
  // 首屏失败交给重试和备份页，不覆盖上次成功的首页快照。
  // 但：如果用户在 loadHome 还没回来之前就点了别的 tab（最常见是冷启动点「题库」），
  // 这里再 go('home') 会把他刚点开的页面顶掉 —— 表现为「点了题库，转一会儿又跳回首页」。
  try {
    await loadHome();
    if (!S.userNav) go('home');
  } catch { if(!S.userNav)showStartupProblem();return; }
  mark('home-rendered');
  scheduleWeeklyBackup(1500);
  // 存一份首屏快照，下次冷启先拿它画第一帧
  try { localStorage.setItem('sg_home_snap', JSON.stringify({ stats: S.stats, subjects: S.subjects, t: Date.now() })); } catch { /* ignore */ }

  // 首屏渲染完了，可以撤掉原生启动图了；浏览器里没有这个桥，忽略即可
  try { if (window.AndroidSplash) window.AndroidSplash.hide(); } catch { /* ignore */ }

  // 下面两件是历史数据迁移，用户看不见，放到下一帧慢慢做
  setTimeout(async () => {
    try { await ensureReviewBackfill(); } catch { /* ignore */ }
    try { spreadLegacyReviews(15); } catch { /* ignore */ }
    // 收藏状态：做题页的「☆ 收藏 / ★ 已收藏」靠它，取一次就够（几百条）
    try {
      const d = await api('/api/favorites?limit=800');
      const list = d.list || d || [];
      S.favIds = new Set((Array.isArray(list) ? list : []).map((f) => String(f.questionId ?? f.id)));
    } catch { /* ignore */ }
  }, 0);

  setTimeout(() => { try { if (window.AndroidSplash) window.AndroidSplash.hide(); } catch { /* ignore */ } }, 1500);
  bindAndroidBack();
  bindSwipe();
  if (!localStorage.getItem('sg_profile') && !S.browsing) openOnboarding();
  // 旧档案可能没有跳过 AI 的标志。独立向导由「我的 → AI 设置」主动打开，不打断首页续答。

  // 内置技能：只要开关是开的、且这台机器还没灌过，就静默装一次。
  // 放在 6 秒后，别和首屏抢 IO；装的是文本（两套合计约 330 KB），失败不打扰用户。
  setTimeout(() => { ensureBuiltinSkills().catch(() => {}); }, 6000);
  // 覆盖安装后内置题库可能落后，静默看一眼有没有增量（几 MB），不打断用户
  setTimeout(silentTikuCheck, 6000);

  // 切到后台后系统可能把下载线程冻住/回收：回到前台先问一句，能续就续上
  const pausePractice = () => {
    pauseAutoNext();
    if (!S.practice.open || examSubmitting) return;
    saveCurrentAnswer();
    tickQCost(true);
    saveSession();
  };
  window.addEventListener('pagehide', pausePractice);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return pausePractice();
    const P = S.practice;
    if (P.open && !examSubmitting) {
      if (!P.qStart) P.qStart = Date.now();
      if (P.exam) {
        P.remaining = practiceState.remainingSeconds(P);
        if (!P.remaining) submitExam();
      }
    }
    scheduleWeeklyBackup();
    if (!window.AppUpdate || !window.AppUpdate.resume) return;
    let r = '';
    try { r = String(window.AppUpdate.resume() || ''); } catch { return; }
    if (r === 'restarted-app' || r === 'restarted-tiku') {
      toast(r === 'restarted-app' ? '已继续下载安装包' : '已继续下载题库');
      if (typeof checkUpdate === 'function') setTimeout(() => checkUpdate(), 300);
    }
    // 后台下载完（或回到前台时已经下载完）→ 提醒装一下
    setTimeout(() => { try { maybeOfferInstall(); } catch { /* ignore */ } }, 800);
  });
})().catch(()=>showStartupProblem());

/** 启动时发现新版本 → 弹窗：立即更新 / 后台下载 / 暂不更新（7 天内不再打扰） */
const UPD_SKIP_KEY = 'sg_upd_skip';
function updSkipped(ver) {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(UPD_SKIP_KEY) || '{}'); } catch { /* ignore */ }
  if (String(s.ver || '') !== String(ver)) return false;
  return Date.now() - Number(s.ts || 0) < 7 * 86400000;
}
function updSkip(ver) {
  try { localStorage.setItem(UPD_SKIP_KEY, JSON.stringify({ ver: String(ver || ''), ts: Date.now() })); } catch { /* ignore */ }
}

/** 引导页关掉之后，把挂起的更新提示补上 */
function flushUpdPending() {
  const p = S.updPending;
  if (!p || !p.app) return;
  S.updPending = null;
  setTimeout(() => { try { showAppUpdatePrompt(p.app, p.tiku || '', p.key); } catch { /* ignore */ } }, 700);
}

function showAppUpdatePrompt(remoteApp, remoteTiku, key = remoteApp) {
  // 引导页盖在上面时不弹，等引导结束再弹（否则用户第一次打开就看到两层叠加）
  const ob = document.getElementById('onboard');
  if (ob && !ob.hidden) { S.updPending = { app: remoteApp, tiku: remoteTiku, key }; return; }
  sheet(`
    <div class="sheet-head"><b>发现新版本</b></div>
    <div class="upd-hero">
      <div class="upd-ver">v${esc(remoteApp)}</div>
      <div class="upd-sub">当前 v${esc(APP_VERSION)} · 覆盖安装，做题记录不会丢</div>
      ${remoteTiku ? `<div class="upd-tiku">题库也有新版：${esc(remoteTiku)}</div>` : ''}
    </div>
    <div class="upd-actions">
      <button class="btn btn-primary" data-upd="now">立即更新</button>
      <button class="btn btn-ghost" data-upd="bg">后台下载</button>
      <button class="btn btn-text" data-upd="later">暂不更新</button>
    </div>
  `);
  const box = document.querySelector('.sheet-wrap:not([hidden]) .sheet');
  if (!box) return;
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-upd]');
    if (!b) return;
    const k = b.dataset.upd;
    if (k === 'now') { closeSheet(); checkUpdate('app'); return; }
    if (k === 'bg') {
      closeSheet();
      try {
        if (window.AppUpdate.checkApp) window.AppUpdate.checkApp(JSON.stringify(manifestUrls()), true);
        else { checkUpdate('app'); return; }
        toast('正在后台检查安装包，下载完成后会提示安装');
      } catch (err) { toast('下载失败：' + err.message); }
      return;
    }
    updSkip(key);
    closeSheet();
    toast('好，7 天后再提醒你');
  });
}

/** 后台下载完回到前台时，提醒装一下 */
function maybeOfferInstall() {
  if (!window.AppUpdate || !window.AppUpdate.status) return;
  let s = null;
  try { s = JSON.parse(window.AppUpdate.status()); } catch { return; }
  if (!s || s.newAppState !== 'done') return;
  const key = 'installed-' + String(s.newAppVersionCode || s.newAppVersion || '');
  if (updSkipped(key)) return;
  sheet(`
    <div class="sheet-head"><b>新版已下载好</b></div>
    <div class="upd-hero">
      <div class="upd-ver">v${esc(s.newAppVersion || '')}</div>
      <div class="upd-sub">点下面直接装，装完自动打开</div>
    </div>
    <div class="upd-actions">
      <button class="btn btn-primary" id="upd-install-now">现在安装</button>
      <button class="btn btn-text" data-upd="later">稍后</button>
    </div>
  `);
  const box = document.querySelector('.sheet-wrap:not([hidden])');
  if (!box) return;
  const go = box.querySelector('#upd-install-now');
  if (go) go.onclick = () => {
    try {
      const r = window.AppUpdate.installApp();
      if (r === 'ok') { toast('已打开安装器'); closeSheet(); }
      else if (r === 'needPermission') toast('请在系统设置里允许「安装未知应用」');
      else toast(String(r || '安装失败'));
    } catch (err) { toast('安装失败：' + err.message); }
  };
  const later = box.querySelector('[data-upd="later"]');
  if (later) later.onclick = () => { updSkip(key); closeSheet(); };
}

/**
 * 启动后静默检查题库版本。只在发现新版本时提示一句，不弹全屏。
 * 之所以需要：覆盖安装时不再整块重拷 320MB 的库（要几十秒），改走增量。
 */
async function silentTikuCheck() {
  const bridge = window.AppUpdate;
  if (!bridge || !bridge.status || !bridge.checkApp) return;
  try {
    const last = Number(localStorage.getItem('sg_silent_check') || 0);
    if (Date.now() - last < 6 * 3600 * 1000) return;
    let s = JSON.parse(bridge.status());
    if (s.running || s.hasPending || s.newAppState === 'downloading' || s.newAppState === 'done') return;
    // 与手动检查共用原生清单校验和缓存。false 只读清单，不下载、不申请权限。
    bridge.checkApp(JSON.stringify(manifestUrls()), false);
    const until = Date.now() + 20000;
    do {
      await new Promise(resolve => setTimeout(resolve, 250));
      s = JSON.parse(bridge.status());
      if (!s.running && s.state !== 'checking') break;
    } while (Date.now() < until);
    if (s.running || s.state !== 'uptodate') return;
    const tiku = s.localVersion && verNewer(s.remoteVersion, s.localVersion) ? s.remoteVersion : '';
    const app = s.newAppAvailable && Number(s.newAppVersionCode) > Number(s.currentVersionCode) ? s.newAppVersion : '';
    const appKey = app ? app + '#' + s.newAppVersionCode : '';
    if (!s.cachedManifest) localStorage.setItem('sg_silent_check', String(Date.now()));
    S.updateHint = tiku || app ? {tiku, app, appKey} : null;
    window.__NEW_APP_VER = app;
    if (S.tab === 'home') refreshView();
    if (app && !updSkipped(appKey)) {
      setTimeout(() => {
        if (S.updateHint?.appKey !== appKey || S.practice.open || !$('#sheet')?.hidden || updSkipped(appKey)) return;
        showAppUpdatePrompt(app, tiku, appKey);
      }, 600);
    }
  } catch { /* 离线或桥还未就绪，不记成功时间，下次启动可以重试。 */ }
}
// 质检钩子：验证「有新版才弹」的判定（模拟器/真机可直接调用）
try { window.__SILENT_CHECK__ = silentTikuCheck; } catch {}
