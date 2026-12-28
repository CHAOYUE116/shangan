/**
 * public/lib/local-queries.js — WebView 与 HTTP 查询引擎 · 纯查询逻辑层
 *
 * 从 server.mjs 抽取的只读题库查询逻辑（SQL + 组装函数），逐字段对齐：
 *   /api/subjects /api/categories /api/papers /api/papers/:id
 *   /api/papers/:id/materials /api/materials /api/practice /api/question /api/chapters
 *
 * 引擎无关设计：本模块不 import 任何 SQLite 实现，由调用方注入适配器：
 *   tiku      — 只读题库库（App: tiku_app.db 中的 tiku 库；含 question_categories/q_materials/q_material_map/materials）
 *   practice  — 用户记录库（App: IndexedDB 记录；本模块仅接受注入的统计结果，不直接查询）
 *   适配器接口：{ get(sql, ...params) -> row|undefined, all(sql, ...params) -> rows }
 *
 * 用法（浏览器/WebView ESM）：
 *   import { createLocalApi } from '../lib/local-queries.js';
 *   const api = createLocalApi(tikuEngine, tikuEngine, { doneIds, chapterStats });
 */

import { FENBI_TREE, GONGJI_TREE, ESSAY_TREE, SHENLUN_TREE, ZONGYING_TREE, ESSAY_SL_PATS, ESSAY_ZY_CONTENT, FENBI_ZY_TREE, ESSAY_SL_CONTENT } from './fenbi-tree.js';
import { createSelector, normalizeRequest, difficultyBand, isEssay } from './selection.js';
import { mapChapterToNode } from './xingce-chapter-map.js';

// ============ SQL（与 server.mjs 预编译语句 1:1） ============
import {checkAnswer as grade} from './grading.js';
import {createCatalog} from './catalog.js';
import {createChapterApi} from './chapter-index.js';

export function readQuestionRow(tiku, id, paperId) {
  const withPaper = paperId != null && paperId !== '' && Number(paperId) !== 0;
  const qid = Number(id);
  if (!Number.isSafeInteger(qid) || (withPaper && !Number.isSafeInteger(Number(paperId)))) return null;
  const sql = 'SELECT q.*, p.name AS paperName, p.subjectName AS subject FROM questions q '
    + 'LEFT JOIN papers p ON p.id = q.paperId WHERE q.questionId = ? '
    + (withPaper ? 'AND q.paperId+0 = CAST(? AS INTEGER) ' : '') + 'ORDER BY q.id LIMIT 1';
  const row = withPaper ? tiku.get(sql, qid, Number(paperId)) : tiku.get(sql, qid);
  if (!row || Number(row.questionId) !== qid || (withPaper && Number(row.paperId) !== Number(paperId))) return null;
  return tiku.resolveRow?.(row) || row;
}

function materialFor(practice, q, subject) {
  // 先走复合索引精确取少量成员，再排序。SQL ORDER BY 在旧库会选错索引并扫描整科。
  const groupId = practice.all('SELECT material_id FROM q_material_map WHERE subject = ? AND question_id = ?', subject, q.questionId)
    .map((row) => row.material_id).filter((id) => id != null).sort((a, b) => a - b)[0];
  if (groupId == null) return { groupId: null, groupIndex: 0, groupTotal: 1 };
  const rows = practice.all('SELECT question_id FROM q_material_map WHERE subject = ? AND material_id = ?', subject, groupId);
  const members = [...new Set(rows.map((m) => Number(m.question_id)))].sort((a, b) => a - b);
  const index = members.indexOf(Number(q.questionId));
  const material = q.material || practice.get('SELECT content FROM q_materials WHERE subject = ? AND material_id = ?', subject, groupId)?.content || null;
  return { groupId, groupIndex: Math.max(0, index), groupTotal: members.length || 1, material };
}
const Q_MATERIALS_BY_PAPER =
  'SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx';

// ============ 智能组卷（行测）本地版常量（与 server.mjs 同构） ============
// 行测考情基准：市地/执法 130 题 / 120 分钟；官方模块序与题量；score 为机构通行单题分值估算
const XINGCE_TEMPLATE = [
  { name: '政治理论', count: 20, score: 0.5, tint: 'tint-red', subs: [['新思想', 10], ['时事政治', 6], ['马克思主义', 2], ['毛中特', 2]] },
  { name: '常识判断', count: 15, score: 0.5, tint: 'tint-amber', subs: [['人文常识', 6], ['法律常识', 3], ['科技常识', 3], ['地理国情', 2], ['经济常识', 1]] },
  { name: '言语理解与表达', count: 30, score: 0.8, tint: 'tint-blue', subs: [['片段阅读', 12], ['逻辑填空', 10], ['语句表达', 8]] },
  { name: '数量关系', count: 10, score: 0.8, tint: 'tint-orange', subs: [['数学运算', 10]] },
  { name: '判断推理', count: 35, score: 0.8, tint: 'tint-violet', subs: [['图形推理', 9], ['定义判断', 9], ['类比推理', 9], ['逻辑判断', 8]] },
  { name: '资料分析', count: 20, score: 1.0, tint: 'tint-green', subs: [['综合', 7], ['增长', 6], ['比重', 3], ['平均数', 3], ['倍数', 1]] },
];
// ============ 职测（事业编·职测）本地版常量（与 server.mjs 同构） ============
// 职测考情（2025 版大纲，联考 A/B/C 类与山东通用）：90 分钟 / 满分 150；A/B/C 各 100 题、山东 90 题
const ZHI_CE_COMMON_SUBS = {
  常识判断: [['常识判断', '人文常识', 8], ['常识判断', '科技常识', 4], ['常识判断', '法律常识', 3], ['常识判断', '地理国情', 3], ['常识判断', '经济常识', 2]],
  言语理解与表达: [['言语理解与表达', '逻辑填空', 8], ['言语理解与表达', '片段阅读', 8], ['言语理解与表达', '语句表达', 4]],
  判断推理: [['判断推理', '图形推理', 7], ['判断推理', '定义判断', 9], ['判断推理', '类比推理', 9], ['判断推理', '逻辑判断', 10]],
  资料分析: [['资料分析', '综合', 6], ['资料分析', '增长', 4], ['资料分析', '比重', 2], ['资料分析', '平均数', 2], ['资料分析', '倍数', 1]],
};
const ZHI_CE_TEMPLATES = {
  '联考A类': {
    total: 100, minutes: 90, score: 150,
    modules: [
      { name: '常识判断', count: 20, tint: 'tint-amber', subs: ZHI_CE_COMMON_SUBS.常识判断 },
      { name: '言语理解与表达', count: 20, tint: 'tint-blue', subs: ZHI_CE_COMMON_SUBS.言语理解与表达 },
      { name: '数量关系', count: 10, tint: 'tint-orange', subs: [['数量关系', '数学运算', 10]] },
      { name: '判断推理', count: 35, tint: 'tint-violet', subs: ZHI_CE_COMMON_SUBS.判断推理 },
      { name: '资料分析', count: 15, tint: 'tint-green', subs: ZHI_CE_COMMON_SUBS.资料分析 },
    ],
  },
  '联考B类': {
    total: 100, minutes: 90, score: 150,
    modules: [
      { name: '常识判断', count: 20, tint: 'tint-amber', subs: ZHI_CE_COMMON_SUBS.常识判断 },
      { name: '言语理解与表达', count: 25, tint: 'tint-blue', subs: ZHI_CE_COMMON_SUBS.言语理解与表达 },
      { name: '数量分析', count: 15, tint: 'tint-orange', subs: [['数量关系', '数学运算', 5], ...ZHI_CE_COMMON_SUBS.资料分析] },
      { name: '判断推理', count: 30, tint: 'tint-violet', subs: ZHI_CE_COMMON_SUBS.判断推理 },
      { name: '综合分析', count: 10, tint: 'tint-red', subs: [['言语理解与表达', '片段阅读', 10]] },
    ],
  },
  '联考C类': {
    total: 100, minutes: 90, score: 150,
    modules: [
      { name: '常识判断', count: 20, tint: 'tint-amber', subs: ZHI_CE_COMMON_SUBS.常识判断 },
      { name: '言语理解与表达', count: 25, tint: 'tint-blue', subs: ZHI_CE_COMMON_SUBS.言语理解与表达 },
      { name: '数量分析', count: 10, tint: 'tint-orange', subs: [['数量关系', '数学运算', 5], ['资料分析', '综合', 2], ['资料分析', '增长', 2], ['资料分析', '比重', 1]] },
      { name: '判断推理', count: 30, tint: 'tint-violet', subs: ZHI_CE_COMMON_SUBS.判断推理 },
      { name: '综合分析', count: 15, tint: 'tint-red', subs: [['数量关系', '数学运算', 5], ...ZHI_CE_COMMON_SUBS.资料分析] },
    ],
  },
  '山东': {
    total: 90, minutes: 90, score: 150,
    modules: [
      { name: '常识判断', count: 15, tint: 'tint-amber', subs: [...ZHI_CE_COMMON_SUBS.常识判断.slice(0, 5), ['政治理论', '新思想', 1]] },
      { name: '言语理解与表达', count: 20, tint: 'tint-blue', subs: ZHI_CE_COMMON_SUBS.言语理解与表达 },
      { name: '数量关系', count: 5, tint: 'tint-orange', subs: [['数量关系', '数学运算', 5]] },
      { name: '判断推理', count: 35, tint: 'tint-violet', subs: ZHI_CE_COMMON_SUBS.判断推理 },
      { name: '资料分析', count: 15, tint: 'tint-green', subs: ZHI_CE_COMMON_SUBS.资料分析 },
    ],
  },
};
const ZHI_CE_SOURCES = [
  { id: 'zcA', label: '联考A类', test: (c) => c === '联考A类' },
  { id: 'zcB', label: '联考B类', test: (c) => c === '联考B类' },
  { id: 'zcC', label: '联考C类', test: (c) => c === '联考C类' },
  { id: 'sd', label: '山东', test: (c) => c === '山东' },
];
const LIAOKAO = new Set(['黑龙江', '吉林', '湖北', '新疆', '江西', '河南', '天津', '重庆', '福建', '安徽', '云南', '河北', '山西', '广西', '青海', '陕西', '贵州', '湖南', '辽宁', '甘肃', '海南', '内蒙古', '宁夏', '西藏', '四川']);
const DULI = new Set(['江苏', '浙江', '广东', '山东', '北京', '上海', '深圳市考', '广州市考']);
const PAPER_SOURCES = [
  { id: 'tikuA', label: '国考', test: (c) => String(c || '').includes('国考') },
  { id: 'tikuB', label: '联考省考', test: (c) => LIAOKAO.has(c) },
  { id: 'tikuC', label: '独立命题', test: (c) => DULI.has(c) },
  { id: 'tikuD', label: '选调/其他', test: (c) => c === '选调' || String(c || '').includes('政法') },
];

/** 按权重比例分配整数配额（largest remainder；与 server allocateQuota 相同） */
function allocateQuota(weights, total) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total <= 0) return weights.map(() => 0);
  const floors = weights.map((w) => Math.floor((w * total) / sum));
  const rest = weights.map((w, i) => [i, (w * total) / sum - floors[i]]);
  rest.sort((a, b) => b[1] - a[1]);
  let remain = total - floors.reduce((a, b) => a + b, 0);
  for (const [i] of rest) {
    if (remain <= 0) break;
    floors[i] += 1;
    remain -= 1;
  }
  return floors;
}

// ============ 工具函数（与 server.mjs 1:1） ============
/** 真题/模拟题过滤（mock: '0'=真题  '1'=模拟题  undefined=不限） */
export function mockCond(mock) {
  if (mock === '0') return " AND (p.category NOT LIKE '%模拟%' AND p.category NOT LIKE '%模考%')";
  if (mock === '1') return " AND (p.category LIKE '%模拟%' OR p.category LIKE '%模考%')";
  return '';
}

// ============ 真题出处标识（2026-11） ============
// 只按卷名推导，不回写 questions.content：题意检索、填空归一化都依赖原文，
// 一旦把「（2026·浙江）」写进 content，搜索「浙江」会命中所有题，指纹匹配也会失准。
const PROVINCES = ['北京', '天津', '河北', '山西', '内蒙古', '辽宁', '吉林', '黑龙江', '上海', '江苏',
  '浙江', '安徽', '福建', '江西', '山东', '河南', '湖北', '湖南', '广东', '广西', '海南',
  '重庆', '四川', '贵州', '云南', '西藏', '陕西', '甘肃', '青海', '宁夏', '新疆'];

/** 卷名 → （2026·浙江） 这样的出处标签；认不出来返回空串 */
export function sourceTagOf(name) {
  const s = String(name || '');
  if (!s) return '';
  const year = (/(20\d{2})/.exec(s) || [])[1] || '';
  let region = '';
  // 卷名本身常带「2017·浙江公务员考试…」「2017·深圳市…」这种写法，先认这个，
  // 比逐省匹配更稳（深圳、广州这类市级卷不在省份表里）。
  const dot = /20\d{2}\s*[·・]\s*([\u4e00-\u9fa5]{2,6}?)(?=公务员|事业单位|事业编|考试|录用|真题|《|$)/.exec(s);
  if (dot) region = dot[1].replace(/(省|市|自治区|回族|维吾尔|壮族|特别行政区)$/, '');
  if (region === '国家' || region === '中央') region = '国考';
  if (!region) for (const p of PROVINCES) if (s.includes(p)) { region = p; break; }
  if (!region) {
    if (/国家公务员|国考|中央机关/.test(s)) region = '国考';
    else if (/联考/.test(s)) region = '联考';
    else if (/事业单位|事业编/.test(s)) region = '事业编';
    else if (/省考/.test(s)) region = '省考';
  }
  if (!year && !region) return '';
  return `（${[year, region].filter(Boolean).join('·')}）`;
}

function safeParse(v) {
  try { return JSON.parse(v); } catch { return null; }
}

/** 组装题目响应（与 server toQuestion 相同：字段名为 id） */
export function toQuestion(q) {
  return {
    id: q.questionId,
    sourceTag: sourceTagOf(q.paperName),
    paperId: q.paperId ?? null,
    chapter: q.chapter,
    type: q.type,
    questionType: q.questionType || null,
    content: q.content,
    contentHtml: q.contentHtml,
    options: Array.isArray(q.options) ? q.options : (safeParse(q.options) || []),
    // 选项的富文本（只有「选项里带公式/图」的题有）：与 options 一一对应，前端优先用它渲染
    optionsHtml: q.optionsHtml ? safeParse(q.optionsHtml) : null,
    answer: q.answer,
    ...(q.answerSource ? {answerSource:q.answerSource} : {}),
    answerIndex: q.answerIndex,
    difficulty: q.difficulty,
    difficultyEst: q.difficulty_est ?? null,
    diffBand: q.diff_band ?? null,
    analysis: q.analysis ?? null,
    analysisHtml: q.analysisHtml ?? null,
    // 材料题：questions.material 是题干自带的整段材料（表格/短文）。早期只查 q_material_map，
    // 而扫 id 入库那批 map 是空的，模考/练习里材料题就只剩题干和选项
    material: q.material || null,
  };
}

export { checkAnswer } from './grading.js';

export function mapEssayChapterToNode(ch) {
  if (/(案例分析|材料分析|综合题|综合分析|材料题|简答|论述)/.test(ch)) return { group: '案例分析题', sub: '全部' };
  if (/(情景模拟|实务处理|应急|沟通)/.test(ch)) return { group: '实务处理题', sub: '全部' };
  if (/(公文|应用文|写作|改错|评改|文稿)/.test(ch)) return { group: '公文写作题', sub: '全部' };
  return null;
}
/** 客观题题型归类（事业编）：章节名 → 题型组（与 server 相同） */
export function essayObjectiveGroup(ch) {
  if (/(单项选择|单选题|单选)/.test(ch)) return '单选';
  if (/(多项选择|多选题|多选)/.test(ch)) return '多选';
  if (/(判断)/.test(ch)) return '判断';
  if (/(不定项)/.test(ch)) return '不定项';
  if (/(填空)/.test(ch)) return '填空';
  return '其他';
}

// ============ 随机练习题量规则（2026-08 用户要求）============
// 行测/职测随机练习固定 15 题；言语理解与表达/判断推理/资料分析（材料组题）放宽到 15-20 封顶；
// 申论/综应（主观题难）固定 2 题。max 用于材料组扩充后的封顶裁剪。
const MATERIAL_GROUPS = ['言语理解与表达', '判断推理', '资料分析'];
function practiceMax(subject, group, chList) {
  if (subject === '公务员·申论' || subject === '事业编·综应') return 2;
  const names = [group, ...(chList || [])].filter(Boolean);
  for (const name of names) {
    const node = mapChapterToNode(name); // 章节/节点名 → 模块（group）
    const label = node ? node.group : name;
    if (MATERIAL_GROUPS.includes(label)) return 20;
  }
  return 15;
}
// ============ 对外 API（引擎注入） ============
/**
 * @param {object} tiku    只读题库适配器（含 materials 表）
 * @param {object} practice 用户记录适配器（q_material_map/q_materials 只读 + 本地记录统计注入）
 * @param {object} [stats] 本地做题统计（App 从 IndexedDB 计算后注入）
 *   stats.doneBySubject: Map<subjectName, number>（答对去重题数）
 *   stats.chapterStats:  Map<subjectName, Map<chapter, {c, ok}>>（每章节 已做/答对）
 *   stats.subStats:      Map<subjectName, Map<`category|sub`, okCount>>（申论/综应索引子项答对数；无记录返回 null）
 *   stats.catStats:      Map<subjectName, Map<`category|sub`, {c, ok}>>（行测/职测索引子项 已做/答对，与 chapterStats 同口径）
 */
export function createLocalApi(tiku, practice, stats = {}) {
  // 注意：stats 是可变引用（local-api 提交答题记录后会替换其 doneBySubject/chapterStats/subStats/catStats 属性），
  // 因此这里不能把三个 Map 捕获为闭包常量，否则首页/章节完成度不会随做题实时刷新。
  const statOf = (k) => stats[k] || new Map();

  const selector = createSelector(tiku, practice, toQuestion);
  const catalog = createCatalog(tiku,practice,toQuestion);
  const directory = createChapterApi(tiku,practice,catalog,stats);
  const api = {
    /** 科目列表（与 /api/subjects 同构；done 来自本地记录） */
    subjects(doneIds=stats.doneIds) {
      return catalog.subjects(doneIds,statOf('doneBySubject'));
    },

    chapters: directory.chapters,
    keypoints: directory.keypoints,

    categories(subject) {
      if (!subject) throw new Error('缺少 subject');
      return catalog.categories(subject);
    },
    papers: catalog.list,
    collections: (s,c,n)=>catalog.list(s,c,n,'collection'),
    paperById: catalog.detail,
    paperRecords: catalog.matchRecords,

    /** 试卷材料（与 /api/papers/:id/materials 同构） */
    paperMaterials(paperId) {
      return tiku.all(Q_MATERIALS_BY_PAPER, paperId);
    },

    /** 单题（与 /api/question 同构；含 subject；材料组题带 material/组信息） */
    checkBatch(items) {
      if (!Array.isArray(items) || !items.length || items.length>200 || items.some(x=>!Number.isSafeInteger(Number(x?.questionId)))) throw Error('判分请求无效');
      const ids=[...new Set(items.map(x=>Number(x.questionId)))];
      const exact=new Map(),first=new Map();
      for(let i=0;i<ids.length;i+=32) {
        const part=ids.slice(i,i+32);
        const sql='SELECT q.questionId,q.paperId,q.type,q.questionType,q.options,q.answer,q.answerIndex FROM questions q WHERE q.questionId IN ('+
          part.map(()=>'?').join(',')+') ORDER BY q.id';
        for(const row of tiku.all(sql,...part)) {
          const key=row.questionId+'|'+row.paperId;
          if(!first.has(row.questionId))first.set(row.questionId,row);
          if(!exact.has(key))exact.set(key,row);
        }
      }
      return items.map(item=>{
        const id=Number(item.questionId);
        let row=Number(item.paperId) ? exact.get(id+'|'+Number(item.paperId)) : first.get(id);
        if (!row)throw Error('判分题号与试卷不符');
        if (tiku.resolveRow && [2,3].includes(row.type) && !String(row.answer||'').trim())row=readQuestionRow(tiku,id,row.paperId);
        return {questionId:id,paperId:row.paperId,...grade(row,item.selected)};
      });
    },
    questionById(id, paperId) {
      const q = readQuestionRow(tiku, id, paperId);
      if (!q) throw Object.assign(new Error('题目不存在或与试卷不符'), { status: 404 });
      const subject = q.subject ?? '';
      const group = materialFor(practice, q, subject);
      // 深度解析（question_deep 可选：旧库没有该表时静默跳过）
      let deep = null;
      try {
        const d = tiku.get('SELECT kadian, ask_model, reasoning, fastest, pitfalls, mother FROM question_deep WHERE questionId = ?', id);
        if (d && (d.kadian || d.reasoning || d.mother || d.fastest)) {
          deep = { kadian: d.kadian, askModel: d.ask_model, reasoning: d.reasoning, fastest: d.fastest, pitfalls: d.pitfalls, mother: d.mother };
        }
      } catch { /* 表不存在 */ }
      return { ...toQuestion(q), ...group, subject, deep, blocked: !!Number(q.q_bad) || !!tiku.blockedIds?.has(q.questionId) };
    },

    /** 题目搜索（题干关键词；跨科目，按 questionId 去重） */
    search(q, limit = 30, opts = {}) {
      const text = String(q || '').trim();
      if (!text) return [];
      const cap = Math.min(Math.max(Number(limit) || 30, 1), 80);
      // 题干和解析都搜：复习时想找的往往是「哪道题讲过这个说法」，那是解析里的内容。
      // 两条独立查询再合并——比一条带 CASE 的聚合 SQL 稳（列级 CASE 里绑参会触发 SQLITE_MISMATCH）。
      const like = `%${text}%`;
      const extra = [];
      const extraArgs = [];
      if (opts.subject) { extra.push('p.subjectName = ?'); extraArgs.push(String(opts.subject)); }
      if (opts.year) {
        // year 是「近 N 年」的 N（3/5/10），不是具体年份：按卷名前四位比大小
        const n = Number(opts.year);
        if (Number.isFinite(n) && n > 0) {
          extra.push("p.name GLOB '20*' AND CAST(SUBSTR(p.name, 1, 4) AS INTEGER) >= ?");
          extraArgs.push(new Date().getFullYear() - (n - 1));
        }
      }
      const tail = extra.length ? ` AND ${extra.join(' AND ')}` : '';
      const cols = `q.questionId id, MIN(q.content) content, MIN(q.chapter) chapter,
                    MIN(p.subjectName) subject, MIN(p.name) paper,
                    MAX(CASE WHEN TRIM(COALESCE(q.analysis, '')) <> '' THEN 1 ELSE 0 END) hasAnalysis`;
      const stem = tiku.all(
        `SELECT ${cols}, 1 inStem, '' snippet, 0 inAnalysis
         FROM questions q JOIN papers p ON p.id = q.paperId
         WHERE q.content LIKE ?${tail}
         GROUP BY q.questionId ORDER BY q.questionId DESC LIMIT ?`,
        ...[like, ...extraArgs, cap]
      );
      const stemIds = new Set(stem.map((r) => String(r.id)));
      const ana = tiku.all(
        `SELECT ${cols}, 0 inStem,
                SUBSTR(MAX(CASE WHEN q.analysis LIKE ? THEN q.analysis ELSE '' END), 1, 1200) snippet,
                1 inAnalysis
         FROM questions q JOIN papers p ON p.id = q.paperId
         WHERE q.analysis LIKE ? AND q.content NOT LIKE ?${tail}
         GROUP BY q.questionId ORDER BY q.questionId DESC LIMIT ?`,
        ...[like, like, like, ...extraArgs, cap]
      );
      const out = stem.slice();
      for (const r of ana) {
        if (out.length >= cap) break;
        if (stemIds.has(String(r.id))) continue;
        out.push(r);
      }
      return out;
    },

    /** 随机出题（与 /api/practice 同构；支持章节/树节点/题组） */
    practice(subject, params = {}) {
      const request = normalizeRequest(subject, params);
      const cap = request.custom || (request.group && isEssay(subject)) ?
        request.count : practiceMax(subject, request.group, request.chapters);
      return selector.select(request,cap,[],directory.members(request));
    },

    generatePaper(params = {}) {
      const subject = params.subject || '公务员·行测';
      if (!['公务员·行测','事业编·职测','事业编·公基'].includes(subject)) {
        return {ok:false, error:'当前科目不支持自动评分组卷，请选择按卷练习'};
      }
      const zc = subject === '事业编·职测';
      const category = zc ? (Object.prototype.hasOwnProperty.call(ZHI_CE_TEMPLATES,params.category) ? params.category : '联考A类') : '';
      const template = zc ? ZHI_CE_TEMPLATES[category] : subject === '公务员·行测' ?
        {modules:XINGCE_TEMPLATE,total:130,minutes:120} : null;
      const count = params.count ?? (zc ? template.total : 20);
      const request = normalizeRequest(subject,{...params,count,category},true);
      if (template) {
        const all = template.modules.filter(m => !request.chapters.length || request.chapters.includes(m.name));
        if (!all.length) return {ok:false,error:'所选模块没有匹配的题目'};
        const weak = new Set(Array.isArray(params.weak) ? params.weak : []);
        const quota = allocateQuota(all.map(m => m.count * (weak.has(m.name) ? 1.3 : 1)),request.count);
        request.template = all.map((m,i) => ({...m,quota:quota[i]}));
      }
      const sources = zc ? ZHI_CE_SOURCES : template ? PAPER_SOURCES : [];
      const questions = selector.select(request,request.count,sources);
      const total = questions.length;
      if (!total) return {ok:false,subject,questions:[],total:0,error:'所选科目、题型和年份内暂无可组卷的题目'};
      const sourceCounts = Object.fromEntries(sources.map(src => [src.id,0]));
      for (const q of questions) sourceCounts[q.sourceId] = (sourceCounts[q.sourceId] || 0) + 1;
      const band = difficultyBand(request,selector.inspect().est);
      return {
        ok:true, subject, category, total, questions, sourceCounts, failedSources:[],
        paperId:'paper_gen_'+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
        title:'智能组卷 · '+subject+(category?'·'+category:'')+' '+total+'题',
        durationMinutes:Math.max(5,Math.round(total*(template ? template.minutes/template.total : 0.75))),
        difficulty:band ? {min:band[1],max:band[2]} : {min:1,max:9},
        notice:total<request.count ? '符合条件且保持完整材料组的题目共选出 '+total+' 道，目标 '+request.count+' 道' : undefined,
      };
    },

  };

  return api;
}

// ============ 错题本/收藏/笔记 来源归类（2026-08-22：5 大模块 tab + 子模块 + 一键整理） ============
// 归档维度：groupKey=大模块（科目），subKey=子模块（章节树大模块 / 自定义题不分子模块 / ''=未分类）
export const SOURCE_GROUPS = [
  { key: '公务员·行测', name: '行测' },
  { key: '事业编·职测', name: '职测' },
  { key: '公务员·申论', name: '申论' },
  { key: '事业编·综应', name: '综应' },
  { key: '事业编·公基', name: '公基' },
  { key: 'custom', name: '自定义题库' },
  { key: '', name: '未分类' },
];

/** groupKey → 展示名（未知 key 归「未分类」） */
export function sourceGroupName(key) {
  return (SOURCE_GROUPS.find((g) => g.key === key) || SOURCE_GROUPS[SOURCE_GROUPS.length - 1]).name;
}

/**
 * 题目来源分类（浏览器与 HTTP 共用）：
 * lookup.question(id) → {paperId, chapter, subjectName}（无则 null，表示题库已移除）；custom- 前缀题无需查询。
 * 返回 {groupKey, groupName, subKey, subName, paperId}：
 *   custom 题 → 自定义题库（不分子模块）；内置题按科目章节目录映射到章节树大模块；
 *   未知科目/未知章节/题已移除 → '' 未分类。
 */
export function classifySource(qid, lookup) {
  const id = String(qid || '');
  if (id.startsWith('custom-')) {
    return { groupKey: 'custom', groupName: sourceGroupName('custom'), subKey: '', subName: '', paperId: null };
  }
  const q = lookup.question(id);
  if (!q) return { groupKey: '', groupName: sourceGroupName(''), subKey: '', subName: '', paperId: null };
  let sub = '';
  const subject = q.subjectName || '';
  if (subject === '公务员·行测' || subject === '事业编·职测') {
    const node = mapChapterToNode(q.chapter);
    sub = node?.group || q.chapter || '其他';
  } else if (subject === '事业编·公基') {
    sub = q.chapter || '其他';
  } else if (subject === '公务员·申论' || subject === '事业编·综应') {
    const node = mapEssayChapterToNode(q.chapter);
    if (node) sub = node.group;
    else if (essayObjectiveGroup(q.chapter) !== '其他') sub = '客观题';
  }
  return { groupKey: subject, groupName: sourceGroupName(subject), subKey: sub, subName: sub, paperId: q.paperId ?? null };
}

export { FENBI_TREE, GONGJI_TREE, ESSAY_TREE, SHENLUN_TREE, ZONGYING_TREE, ESSAY_SL_PATS, ESSAY_ZY_CONTENT, FENBI_ZY_TREE, ESSAY_SL_CONTENT, mapChapterToNode };

