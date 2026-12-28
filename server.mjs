/**
 * 考公刷题 Web 服务（零依赖）
 *  - 静态文件：public/
 *  - 题库 API：tiku.db（node:sqlite 只读）
 *  - 刷题/判分逻辑：选择题 answerIndex 判分；多选数组判分；申论返回 AI 批改占位
 *  - AI 配置 API：ai-config.db（五个 AI 智能体的 prompt/skill/key/url 热更新）
 *
 * 启动：node server.mjs [端口]   （默认 3000）
 */
import http from 'node:http';
import {aiUrl, visionAgent, urlMessage, serviceUrl} from './public/lib/endpoints.js';
import {pictureReference} from './public/lib/image-assets.js';
import { HOST, serviceAccess, localPath, publicFile, readText } from './lib/dev-service.mjs';
import {createSqliteRecords} from './lib/record-store.mjs';
import {createRecordsApi} from './public/local-api.js';
import {createLocalHandler} from './public/local-handler.js';
import { withQualityReference } from './lib/source-quality.mjs';
import { createLocalApi, readQuestionRow, checkAnswer, toQuestion, SOURCE_GROUPS, sourceGroupName, classifySource as classify } from './public/lib/local-queries.js';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { listAgents, getAgent, updateAgent, getHistory, callAgent, initAiConfig, listUserSkills, addUserSkill, deleteUserSkill } from './lib/ai-agents.mjs';
import { extractMaterialFromPdf } from './lib/pdf-ocr.mjs';
import { customQuestionHtml, parseImages } from './public/lib/custom-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 3000);
const checkAccess = serviceAccess(process.env.SHANGAN_LOCAL_PASSWORD);
const testing=process.argv.includes('--test-in-memory');
if(testing && (PORT!==0 || !process.send || process.env.AI_CONFIG_DB!==':memory:' || !process.env.SHANGAN_TEST_BANK)) {
  throw Error('测试服务只能由 tools/tests/with-server.mjs 以独立端口和内存库启动');
}
const bankRoot=testing ? process.env.SHANGAN_TEST_BANK : __dirname;
const DB_FILE = path.join(bankRoot, 'tiku.db');
const PUBLIC_DIR = path.join(__dirname, 'public');
const outDir = path.join(bankRoot, 'out');

if (!fs.existsSync(DB_FILE)) {
  console.error(`✗ 找不到题库文件: ${DB_FILE}`);
  console.error('  题库以 tiku.db.part-* 分卷随仓库分发，请先运行一次：node tools/reassemble-tiku.mjs');
  process.exit(1);
}

const db = new DatabaseSync(DB_FILE, { readOnly: true });

// 题库完整性守卫：重组不完整/分卷损坏会拼出缺表的库，这里给出可执行的指引而不是让接口报 no such table
{
  const hasSchema = db.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('questions','papers')"
  ).get().n;
  if (hasSchema < 2) {
    console.error('✗ tiku.db 不完整（缺少题库核心表）。可能是分卷下载不完整或重组时 MD5 校验失败后被忽略。');
    console.error('  处理：删除 tiku.db → 重新 git clone 本仓库 → 再运行 node tools/reassemble-tiku.mjs（看它是否打印 MD5 校验通过）。');
    process.exit(1);
  }
}
initAiConfig(); // 初始化 ai-config.db（首次自动写入五个 AI 默认配置）

// ---------- 做题记录库（可写 practice.db，独立于只读 tiku.db） ----------
const PRACTICE_DB = testing ? ':memory:' : path.join(__dirname, 'practice.db');
const pdb = new DatabaseSync(PRACTICE_DB, { timeout: 10000 });

// ---------- 派生索引自检（question_categories / q_materials / q_material_map 存于 practice.db） ----------
// 这三张表是纯派生数据（无用户数据）：新机上由随仓库分发的 tiku-index.db 自动灌入，一次性。
{
  const DERIVED = ['question_categories', 'q_materials', 'q_material_map'];
  const exists = (t) =>
    pdb.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?").get(t).n > 0;
  const missing = DERIVED.filter((t) => !exists(t));
  if (missing.length > 0) {
    const IDX_FILE = path.join(bankRoot, 'tiku-index.db');
    if (!fs.existsSync(IDX_FILE)) {
      console.error(`✗ practice.db 缺少派生索引表（${missing.join(', ')}），且找不到 tiku-index.db。`);
      console.error('  请确认已完整 git clone 本仓库（勿用第三方下载工具），仓库根目录应有 tiku-index.db。');
      process.exit(1);
    }
    console.log('… 首次运行：从 tiku-index.db 灌入派生索引（一次性，不影响你的做题记录）');
    pdb.exec(`ATTACH DATABASE '${IDX_FILE.replace(/'/g, "''")}' AS idxsrc`);
    pdb.exec(`
      CREATE TABLE IF NOT EXISTS question_categories (
        question_id INTEGER NOT NULL,
        subject TEXT NOT NULL,
        category TEXT NOT NULL,
        sub TEXT NOT NULL,
        updated_at TEXT DEFAULT (datetime('now','localtime')),
        PRIMARY KEY (question_id, subject)
      );
      CREATE INDEX IF NOT EXISTS idx_qc_category ON question_categories(category, sub);
      CREATE TABLE IF NOT EXISTS q_materials (
        material_id INTEGER NOT NULL,
        subject TEXT NOT NULL,
        content TEXT,
        updated_at TEXT DEFAULT (datetime('now','localtime')),
        PRIMARY KEY (material_id, subject)
      );
      CREATE TABLE IF NOT EXISTS q_material_map (
        question_id INTEGER NOT NULL,
        subject TEXT NOT NULL,
        material_id INTEGER,
        PRIMARY KEY (question_id, subject)
      );
    `);
    for (const t of DERIVED) {
      const n = pdb.prepare(`INSERT OR REPLACE INTO main.${t} SELECT * FROM idxsrc.${t}`).run().changes;
      console.log(`  ${t}: ${n} 行`);
    }
    pdb.exec('DETACH DATABASE idxsrc');
    console.log('… 索引灌入完成');
  }
}
// 附加只读题库,供 practice.db 侧的统计 SQL 引用真实题目(排除已删题的索引残留)
pdb.exec(`ATTACH DATABASE ${JSON.stringify(DB_FILE)} AS tiku`);
pdb.exec(`
  CREATE TABLE IF NOT EXISTS practice_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    paper_id INTEGER DEFAULT NULL,
    subject TEXT NOT NULL,
    chapter TEXT NOT NULL DEFAULT '',
    question_type INTEGER DEFAULT 0,
    selected TEXT DEFAULT '',
    is_correct INTEGER,             -- 客观题 0/1；主观题（申论/综应）为 NULL 待批改
    cost_ms INTEGER DEFAULT 0,
    archived INTEGER DEFAULT 0,     -- 错题本移除标记（保留历史供统计/进度 AI）
    group_key TEXT DEFAULT '',      -- 错题本/收藏/笔记 来源归档：大模块（科目名 / 'custom' / ''=未分类）
    sub_key TEXT DEFAULT '',        -- 子模块（章节树大模块；自定义题不分子模块）
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_records_subject ON practice_records(subject, chapter);
  CREATE INDEX IF NOT EXISTS idx_records_correct ON practice_records(is_correct);
  CREATE INDEX IF NOT EXISTS idx_records_time ON practice_records(created_at);
`);
// 兼容已存在的库：补充 archived 列
try { pdb.exec('ALTER TABLE practice_records ADD COLUMN archived INTEGER DEFAULT 0'); } catch {}
// 兼容已存在的库：补充来源归档列（group_key/sub_key，旧数据靠"一键整理"回填）
try { pdb.exec("ALTER TABLE practice_records ADD COLUMN group_key TEXT DEFAULT ''"); } catch {}
try { pdb.exec("ALTER TABLE practice_records ADD COLUMN sub_key TEXT DEFAULT ''"); } catch {}
// 来源归档索引（旧库补列后才可建，故单独执行）
try { pdb.exec('CREATE INDEX IF NOT EXISTS idx_records_group ON practice_records(group_key, sub_key, archived, is_correct)'); } catch {}
// 兼容已存在的库：custom_batches 补充 subject 列（旧库无此列）
try { pdb.exec('ALTER TABLE custom_batches ADD COLUMN subject TEXT DEFAULT \'自定义\''); } catch {}
// ---- 自定义题库（2026-08-15）：批次 = 一次导入的文件；题目字段与粉笔 questions 同构 ----
pdb.exec(`
  CREATE TABLE IF NOT EXISTS custom_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    subject TEXT DEFAULT '自定义',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS custom_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    prompt TEXT NOT NULL,
    material TEXT DEFAULT '',
    options TEXT DEFAULT '[]',
    answer TEXT DEFAULT '',
    answer_index INTEGER DEFAULT -1,
    analysis TEXT DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_cq_batch ON custom_questions(batch_id);
`);
// 兼容已存在的库：自定义题补充 images 列（图片题：题干图/材料图，JSON [{role,dataUrl}]）
try { pdb.exec("ALTER TABLE custom_questions ADD COLUMN images TEXT DEFAULT '[]'"); } catch {}
// 兼容已存在的库：自定义题补充 material_id 列（材料分组：同 material_id 的题共用一份材料，刷题时显示 第 n/m 小问）
try { pdb.exec("ALTER TABLE custom_questions ADD COLUMN material_id TEXT DEFAULT ''"); } catch {}
// 申论材料缓存表（从真题 PDF OCR 提取）
pdb.exec(`
  CREATE TABLE IF NOT EXISTS materials (
    paper_id INTEGER PRIMARY KEY,
    subject TEXT NOT NULL,
    name TEXT DEFAULT '',
    text TEXT NOT NULL,
    pages INTEGER DEFAULT 0,
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);
// 材料库（materials.db：PDF 提取的"材料1..N"分块，独立可写库）
const MATERIALS_DB = path.join(bankRoot, 'materials.db');
let mdb = null;
try { if (fs.existsSync(MATERIALS_DB)) mdb = new DatabaseSync(MATERIALS_DB, { readOnly: true }); } catch {}
// 收藏表（跨设备同步）
pdb.exec(`
  CREATE TABLE IF NOT EXISTS favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL UNIQUE,
    subject TEXT DEFAULT '',
    chapter TEXT DEFAULT '',
    group_key TEXT DEFAULT '',      -- 来源归档：大模块（科目名 / 'custom' / ''=未分类）
    sub_key TEXT DEFAULT '',        -- 子模块（章节树大模块；自定义题不分子模块）
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);
// 兼容已存在的库：收藏补充来源归档列
try { pdb.exec("ALTER TABLE favorites ADD COLUMN group_key TEXT DEFAULT ''"); } catch {}
try { pdb.exec("ALTER TABLE favorites ADD COLUMN sub_key TEXT DEFAULT ''"); } catch {}
// 笔记表（跨设备同步；一题一笔记，重复添加=更新；question_id 用 TEXT 支持 custom- 前缀自定义题）
pdb.exec(`
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id TEXT NOT NULL UNIQUE,
    subject TEXT DEFAULT '',
    chapter TEXT DEFAULT '',
    note TEXT DEFAULT '',
    group_key TEXT DEFAULT '',      -- 来源归档：大模块（科目名 / 'custom' / ''=未分类）
    sub_key TEXT DEFAULT '',        -- 子模块（章节树大模块；自定义题不分子模块）
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);
// 兼容已存在的库：笔记补充来源归档列
try { pdb.exec("ALTER TABLE notes ADD COLUMN group_key TEXT DEFAULT ''"); } catch {}
try { pdb.exec("ALTER TABLE notes ADD COLUMN sub_key TEXT DEFAULT ''"); } catch {}
// AI 解析缓存表（同一题同一作答只调一次 LLM，之后秒回；跨设备同步）
pdb.exec(`
  CREATE TABLE IF NOT EXISTS ai_explains (
    question_id INTEGER NOT NULL,
    selected TEXT NOT NULL DEFAULT 'none',
    correct TEXT NOT NULL DEFAULT 'none',
    content TEXT NOT NULL,
    image_note TEXT,
    model TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (question_id, selected, correct)
  );
`);

// ---------- 工具 ----------
const json = (res, code, data) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
};
const err = (res, code, msg) => json(res, code, { error: msg });

/** 多模态识图调用（OpenAI 兼容 image_url 格式，用于 GLM-4.1V-Thinking-Flash / GLM-4V-Flash 等视觉模型）
 *  含 429 限流自动重试（免费视觉模型常见访问量过大）
 *  mode='ocr' 时提示词为作答文字转写，否则为图形/图表转写 */
async function callVision(apiKey, baseUrl, model, imgs, mode = 'describe') {
  if (!apiKey || !baseUrl) return { error: '未配置 API key/URL' };
  if(!aiUrl(baseUrl))return {error:urlMessage};
  const url = baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const text = mode === 'ocr'
    ? '这是一张考生手写或打印的答题纸图片。请逐字准确转写图片中的全部作答文字（包括标点、数字、段落换行）。要求：1) 手写潦草处根据上下文合理推断；2) 不要修改、润色或添加任何内容；3) 只输出识别出的原文，不要任何解释或标记。'
: mode === 'structure'
	    ? '这是一张考公题目图片（试卷/练习册/资料截图，可能包含一道或多道题，也可能混有笔记、页码、答题App界面元素等非题目内容）。\n\n请仔细观察整张图片，先筛选出真正的题目，再每道题整理为结构化 JSON。\n\n## 一、题型识别\n\n### 1. 图形推理题\n- 题干：引导语如「从所给的四个选项中，选择最合适的一个填入问号处」「左图为给定的多面体」「左边给定的是正方体的外表面展开图」「把下面的六个图形分为两类」等\n- 选项：\n  - 普通图推 → 图片中选项是图形，无法转写文字时写 {"A. A", "B. B", "C. C", "D. D"}\n  - 分类题（题干含「把下面的六个图形分为两类」）→ 选项是编号文字，原样保留如 "A. ①②④，③⑤⑥"\n- prompt 只放引导语原文，不要描述图形内容\n\n### 2. 定义判断题\n- 题干：一段概念定义 + 问题「根据上述定义，下列…」「以下符合…的是」「以下不属于…的是」\n- 选项：4 个完整的事例描述，逐字转写\n\n### 3. 逻辑判断题\n- 题干：一段论述 + 问题\n- 选项：4 个完整推理\n\n### 4. 判断题（对错题）\n- 选项固定为 ["正确", "错误"]\n- answer 为"正确"或"错误"\n\n### 5. 材料题（资料分析/一拖五）\n- 题干前有材料（图表或文字），材料文字摘要放入 material 字段\n- 每道小题独立一条记录，每条的 material 都填同一材料\n\n## 二、输出格式\n{"questions":[{"prompt":"题干","material":"材料（没有则为空字符串）","options":["A. 选项1","B. 选项2"],"answer":"答案字母，单选如 A / 多选如 ABD / 判断如 正确；图片未显示答案则留空","analysis":"解析（没有则为空字符串）","category":"题目分类（言语理解/判断推理/数量关系/资料分析/常识判断/申论/综应；不确定则留空）"}]}\n\n## 三、要求\n1) 忠实图片内容，不编造、不补全缺失信息；一道题一个对象\n2) 图形推理题选项为占位符 "A. A" "B. B" "C. C" "D. D"，不要编造图形文字\n3) 分类题选项完整保留编号文字，如 "A. ①②④，③⑤⑥"\n4) 材料题的图表文字尽量准确转写进 material\n5) answer 只能从图片中明确标注的答案信息提取；图片未显示答案时必须留空字符串，禁止自行计算\n6) 判断图片中题目的类别并填入 category 字段\n7) 过滤噪音：页码、标题、答题按钮、统计行等非题目内容\n8) 只输出一个 JSON，不要任何其他文字、解释、Markdown 代码块或思考过程'
    : '这是一道考公题目的图片（可能包含题干图形序列和 A/B/C/D 选项图形）。请逐一详细转写图片中的全部内容：题干部分描述每个图形的形状/线条/数量/位置/规律；选项部分标注 A/B/C/D 对应关系。不要遗漏任何图形或文字。';
  const content = [
    { type: 'text', text },
    ...imgs.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.b64}` } })),
  ];
  const body = { model, messages: [{ role: 'user', content }], temperature: 0.1, max_tokens: mode === 'structure' ? 8000 : 4000, stream: false };
  // 推理型模型（mimo/deepseek 等）默认思维链极长，会吃光 max_tokens 导致 content 为空；
  // 传 reasoning_effort=low 抑制过度思考（网关不支持时自动回退重试）
  body.reasoning_effort = 'low';
  let lastErr = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 90000);
      const r = await fetch(url, {redirect:'error',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (r.status === 429 || r.status >= 500) {
        lastErr = `识图 API ${r.status}（第 ${attempt} 次，稍后重试）`;
        // 429 限流（智谱等免费视觉模型 RPM 极低，重试本身也消耗配额）：等 60 秒、最多重试 2 次；其他 5xx 短等
        if (attempt < 3) await new Promise((res) => setTimeout(res, r.status === 429 ? 60000 : attempt * 4000));
        continue;
      }
      if (!r.ok) {
        const text = (await r.text()).slice(0, 200);
        // 部分模型 max_tokens 上限较低（如 glm-4v-flash 仅 1024）→ 降级后重试
        if (/max_tokens/i.test(text) && body.max_tokens > 1024 && attempt < 3) {
          body.max_tokens = 1024;
          lastErr = `识图 API ${r.status}: max_tokens 超限，降级为 1024 重试`;
          continue;
        }
        // 网关不支持 reasoning_effort 参数 → 去掉后重试一次
        if (body.reasoning_effort && (r.status === 400 || r.status === 422 || /reasoning_effort|Unknown parameter|Unsupported parameter/i.test(text)) && attempt < 3) {
          delete body.reasoning_effort;
          lastErr = `识图 API ${r.status}: 网关不支持 reasoning_effort，去掉后重试`;
          continue;
        }
        return { error: `识图 API ${r.status}: ${text}` };
      }
      const d = await r.json().catch(() => null);
      if (!d) return { error: `识图 API 返回异常：状态 200 但响应体不是有效 JSON（网关异常）` };
      const c = d.choices?.[0]?.message?.content;
      if (c) return { content: c };
      // 推理模型思维链吃光 max_tokens 的典型表现：finish_reason=length 且只有 reasoning_content
      const reason = d.choices?.[0]?.finish_reason;
      const hasReasoning = !!d.choices?.[0]?.message?.reasoning;
      if (reason === 'length' && hasReasoning) {
        return { error: '识图模型输出超长被截断（思维链吃光 max_tokens）。请在 AI 设置页把识图转写员 max_tokens 调大到 8000 以上，或切换非推理型识图模型。' };
      }
      return { error: '识图返回为空' };
    } catch (e) {
      lastErr = `识图请求失败: ${e.message}`;
      if (attempt < 3) await new Promise((res) => setTimeout(res, attempt * 4000));
    }
  }
  return { error: lastErr };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

/** 判分：选项索引 → 是否正确（与前端 judge 逻辑对齐） */
// node:sqlite 无 transaction()，手工事务包装
function withTx(fn) {
  pdb.exec('BEGIN');
  try { const r = fn(); pdb.exec('COMMIT'); return r; }
  catch (e) { try { pdb.exec('ROLLBACK'); } catch {} throw e; }
}

// ---------- 预编译查询 ----------
const qPaperById = db.prepare(
  "SELECT id, subjectName, category, name, questionCount, difficulty, chapters FROM papers WHERE id = ?"
);
// 深度解析表（可选：旧库/未导入时不存在）
const hasDeep = db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='question_deep'").get().n > 0;
// 本地和 HTTP 使用同一份按（题号、试卷）定位的单题查询。
function queryAdapter(database) {
  return {
    get: (sql, ...args) => database.prepare(sql).get(...args),
    all: (sql, ...args) => database.prepare(sql).all(...args),
  };
}
const tikuReader = withQualityReference(queryAdapter(db),path.join(bankRoot,'app-assets','tiku_app.db'));
const figureFile=path.join(PUBLIC_DIR,'next','image-index.json');
if(fs.existsSync(figureFile)) {
  tikuReader.blockedIds ||= new Set();
  for(const id of JSON.parse(fs.readFileSync(figureFile,'utf8')).blocked||[]) tikuReader.blockedIds.add(id);
}
const imageFile=path.join(bankRoot,'app-assets','images.db');
let formulaReader;
const sharedQuestions = createLocalApi(tikuReader, queryAdapter(pdb));
const practiceStore=createSqliteRecords(pdb);
const recordApi=createRecordsApi(practiceStore,{...tikuReader,...queryAdapter(pdb)});
const handleRecords=createLocalHandler({query:sharedQuestions,records:recordApi,store:practiceStore});
const qQuestionById = db.prepare(hasDeep
  ? `SELECT q.questionId, q.paperId, q.chapter, q.type, q.questionType, q.content, q.contentHtml, q.options, q.answer, q.answerIndex, q.difficulty, q.analysis,
            d.kadian, d.ask_model, d.reasoning, d.fastest, d.pitfalls, d.mother
     FROM questions q LEFT JOIN question_deep d ON d.questionId = q.questionId
     WHERE q.questionId = ? LIMIT 1`
  : "SELECT questionId, paperId, chapter, type, content, contentHtml, options, answer, answerIndex, difficulty, analysis, analysisHtml FROM questions WHERE questionId = ? LIMIT 1");

function classifySource(questionId) {
  return classify(questionId,{question(id) {
    const row=qQuestionById.get(id);
    return row ? {...row,subjectName:qPaperById.get(row.paperId)?.subjectName} : null;
  }});
}

function completedIds(subject) {
  const done=new Map();
  const query='SELECT DISTINCT subject,question_id FROM practice_records WHERE is_correct IS NOT NULL';
  const rows=subject ? pdb.prepare(query+' AND subject=?').iterate(subject) : pdb.prepare(query).iterate();
  for(const r of rows) {
    if(!done.has(r.subject)) done.set(r.subject,new Set());
    done.get(r.subject).add(Number(r.question_id));
  }
  return done;
}

function buildSourceGroups(rows) {
  const totals = new Map();
  const subs = new Map();
  for (const r of rows) {
    totals.set(r.g, (totals.get(r.g) || 0) + r.c);
    if (!subs.has(r.g)) subs.set(r.g, new Map());
    subs.get(r.g).set(r.s || '', (subs.get(r.g).get(r.s || '') || 0) + r.c);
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

/**
 * 自定义题材料分组组装（Web/App 双端同构）：
 * 同一 material_id 的题归为一组（组内按 id 升序，整组在出题序列中连续排列），
 * 组内所有题共用「第一个有材料内容」的题的材料文本与材料图，并标记 groupId/groupIndex/groupTotal，
 * 前端据此显示材料框与「第 n/m 小问」（material_id 为空的题不分组、保持原顺序）。
 * rows: 按 id 升序的 custom_questions 行；mapper(r): 单题行 → 出题对象。
 */
function groupCustomPracticeRows(rows, mapper) {
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const groups = new Map();   // material_id -> 成员行（组内 id 升序）
  const order = [];           // 'q:<id>' | 'g:<gid>'：出题序列（按组首次出现位置放置整组）
  for (const r of rows) {
    const gid = String(r.material_id || '').trim();
    if (!gid) { order.push('q:' + r.id); continue; }
    if (!groups.has(gid)) { groups.set(gid, []); order.push('g:' + gid); }
    groups.get(gid).push(r);
  }
  const out = [];
  for (const key of order) {
    if (key.startsWith('q:')) {
      const r = byId.get(key.slice(2));
      if (r) out.push(mapper(r));
      continue;
    }
    const gid = key.slice(2);
    const members = groups.get(gid);
    // 材料持有者：组内第一个有材料文本的题（否则取组首题；其材料可能为空）
    const holder = members.find((m) => String(m.material || '').trim()) || members[0];
    const holderMatImgs = parseImages(holder.images).filter((im) => im.role === 'material');
    const holderHtml = customQuestionHtml({ ...holder, images: holderMatImgs }).materialHtml;
    members.forEach((m, i) => {
      const q = mapper(m);
      q.material = String(holder.material || '').trim();
      q.materialHtml = holderHtml;
      q.groupId = gid;
      q.groupIndex = i;
      q.groupTotal = members.length;
      out.push(q);
    });
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  const access=checkAccess(req);
  if(access!==200) {
    if(access===401)res.setHeader('WWW-Authenticate','Basic realm="Shangan local"');
    return err(res,access,access===401?'请先登录本机调试服务':'仅允许本机同源访问');
  }
  let url,pathname;
  try { ({url,pathname}=localPath(req.url)); } catch { return err(res,400,'请求地址无效'); }

  if(pathname.startsWith('/formula/') && req.method==='GET'){
    const key=pathname.slice('/formula/'.length);
    if (!/^[a-zA-Z0-9_-]{1,1024}$/.test(key)||!fs.existsSync(imageFile))return err(res,404,'缺少图片');
    try {
      if(!formulaReader){
        const images=new DatabaseSync(imageFile,{readOnly:true});
        formulaReader=images.prepare('SELECT mime,blob FROM images WHERE key=?');
      }
      const rec=formulaReader.get(key);
      if(!rec?.blob?.length || !/^image\/(png|gif|jpeg|webp)$/.test(rec.mime))return err(res,404,'缺少图片');
      res.writeHead(200,{'Content-Type':rec.mime,'Content-Length':rec.blob.length,'Cache-Control':'private,max-age=86400','X-Content-Type-Options':'nosniff'});
      return res.end(rec.blob);
    } catch {return err(res,503,'离线图片暂不可用');}
  }

  // ---- API ----
  if (pathname.startsWith('/api/')) {
    try {
      if (pathname === '/api/subjects' && req.method === 'GET') {
        return json(res,200,sharedQuestions.subjects(completedIds()));
      }
      if (pathname === '/api/categories' && req.method === 'GET') {
        const subject=url.searchParams.get('subject');
        if (!subject) return err(res,400,'缺少 subject');
        return json(res,200,sharedQuestions.categories(subject));
      }
      if (req.method==='GET' && ['/api/chapters','/api/keypoints'].includes(pathname)) {
        const subject=url.searchParams.get('subject');
        if(!subject) return err(res,400,'缺少 subject');
        const query=pathname==='/api/chapters' ? sharedQuestions.chapters : sharedQuestions.keypoints;
        return json(res,200,query(subject,url.searchParams.get('mock')||'',url.searchParams.get('year')||'all',completedIds(subject)));
      }
      // 试卷列表
      if (['/api/collections','/api/papers'].includes(pathname) && req.method === 'GET') {
        const s=url.searchParams.get('subject');
        if (!s) return err(res,400,'缺少 subject');
        const list=pathname==='/api/collections' ? sharedQuestions.collections : sharedQuestions.papers;
        return json(res,200,list(s,url.searchParams.get('category'),Number(url.searchParams.get('limit') || 50)));
      }
      if (/^\/api\/papers\/\d+$/.test(pathname) && req.method==='GET') {
        const id=Number(pathname.split('/')[3]);
        try {
          return json(res,200,sharedQuestions.paperById(id,{limit:url.searchParams.get('limit'),offset:url.searchParams.get('offset')}));
        } catch (error) {return err(res,error.status||409,error.message);}
      }
      // 试卷材料（materials.db 分块：材料1..N）
      if (pathname.match(/^\/api\/papers\/\d+\/materials$/) && req.method === 'GET') {
        const id = Number(pathname.split('/')[3]);
        if (!mdb) return json(res, 200, []);
        const rows = mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(id);
        return json(res, 200, rows);
      }
      // 按 paperId 查材料（同卷多题复用缓存）
      if (pathname === '/api/materials' && req.method === 'GET') {
        const paperId = Number(url.searchParams.get('paperId') || 0);
        if (!mdb || !paperId) return json(res, 200, []);
        const rows = mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(paperId);
        return json(res, 200, rows);
      }
      // 按章节随机出题（刷题；mock=0 真题 / mock=1 模拟题 / 缺省不限；chapters 逗号分隔多章节；group+sub 按树节点）
      if (pathname === '/api/practice' && req.method === 'GET') {
        const opts = Object.fromEntries(url.searchParams);
        if (!opts.subject) return err(res,400,'缺少 subject');
        return json(res,200,sharedQuestions.practice(opts.subject,opts));
      }

      if (pathname === '/api/search' && req.method === 'GET') {
        const { q,limit,subject,year } = Object.fromEntries(url.searchParams);
        return json(res, 200, {list:sharedQuestions.search(q,limit || 30,{subject,year})});
      }
      // 单题详情（错题本/收藏夹点进重练用；与 /api/practice 同一输出结构）
      if (pathname === '/api/question' && req.method === 'GET') {
        const raw = url.searchParams.get('id') || '';
        // 自定义题：custom- 前缀 → 从 custom_questions 取（错题/收藏重做入口）
        if (String(raw).startsWith('custom-')) {
          const cid = Number(String(raw).replace(/^custom-/, ''));
          const cr = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(cid);
          if (!cr) return err(res, 404, '题目不存在');
          const b = pdb.prepare('SELECT name, subject FROM custom_batches WHERE id = ?').get(cr.batch_id) || {};
          const { contentHtml, materialHtml } = customQuestionHtml({ ...cr, images: parseImages(cr.images) });
          return json(res, 200, {
            questionId: String(raw), id: String(raw), type: 'custom',
            content: cr.prompt, contentHtml, material: cr.material || '', materialHtml,
            options: JSON.parse(cr.options || '[]'), answer: cr.answer || '', answerIndex: cr.answer_index == null ? -1 : Number(cr.answer_index),
            analysis: cr.analysis || '',
            subject: (b.subject || '自定义').trim() || '自定义', chapter: b.name || '',
          });
        }
        const id = Number(raw);
        if (!id) return err(res, 400, '缺少 id');
        try {
          return json(res, 200, sharedQuestions.questionById(id, url.searchParams.get('paperId')));
        } catch (error) {
          if (error.status === 404) return err(res, 404, error.message);
          throw error;
        }
      }
      // 智能组卷：POST /api/paper/generate —— 契约 intelligent-paper-contract.md §4.1（行测 + 职测）
      if (pathname === '/api/paper/generate' && req.method === 'POST') {
        const raw = await readText(req);
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch { /* 保持 {} */ }
        try {
          return json(res, 200, sharedQuestions.generatePaper(body));
        } catch (e) {
          return json(res, 200, { ok: false, error: `组卷失败：${e.message}` });
        }
      }
      // 收藏分组总览（5 大模块 + 未分类）
      if (pathname === '/api/favorites/groups' && req.method === 'GET') {
        const rows = pdb.prepare(`SELECT group_key g, sub_key s, COUNT(*) c FROM favorites GROUP BY group_key, sub_key`).all();
        return json(res, 200, buildSourceGroups(rows));
      }
      // 收藏：列表（join tiku.questions 取题目摘要；支持分页与来源归档过滤，兼容旧纯数组结构）
      if (pathname === '/api/favorites' && req.method === 'GET') {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 50), 1), 200);
        const offset = Math.max(Number(url.searchParams.get('offset') || 0), 0);
        const hasGroup = url.searchParams.has('group');
        const group = url.searchParams.get('group') ?? '';
        const sub = url.searchParams.get('sub') ?? '';
        const groupCond = hasGroup ? 'AND group_key = ?' : '';
        const subCond = sub !== '' ? 'AND sub_key = ?' : '';
        const params = hasGroup ? [group, ...(sub !== '' ? [sub] : []), limit, offset] : [limit, offset];
        const rows = pdb.prepare(`
          SELECT f.question_id, f.subject, f.chapter, f.created_at, f.group_key, f.sub_key, q.content, q.type
          FROM favorites f
          LEFT JOIN tiku.questions q ON q.questionId = f.question_id
          WHERE 1=1 ${groupCond} ${subCond}
          ORDER BY f.id DESC LIMIT ? OFFSET ?
        `).all(...params);
        const total = pdb.prepare(`SELECT COUNT(*) n FROM favorites WHERE 1=1 ${groupCond} ${subCond}`).get(...(hasGroup ? [group, ...(sub !== '' ? [sub] : [])] : [])).n;
        const list = rows.map((r) => {
          let content = null;
          let type = null;
          if (String(r.question_id).startsWith('custom-')) {
            const cid = Number(String(r.question_id).replace(/^custom-/, ''));
            const cr = pdb.prepare('SELECT prompt, images FROM custom_questions WHERE id = ?').get(cid);
            if (cr) { content = cr.prompt + (parseImages(cr.images).length ? ' [图]' : ''); type = 'custom'; }
          } else {
            const q = qQuestionById.get(r.question_id);
            if (q) { content = q.content; type = q.type; }
          }
          return {
            questionId: r.question_id,
            subject: r.subject,
            chapter: r.chapter,
            time: r.created_at,
            content: content ? content.slice(0, 80) : null,
            type,
          };
        });
        return json(res, 200, { list, total, offset, limit, hasMore: offset + list.length < total });
      }
      // 收藏：添加/取消
      if (pathname === '/api/favorites' && (req.method === 'POST' || req.method === 'DELETE')) {
        const body = await readText(req);
        const { questionId, subject, chapter } = JSON.parse(body || '{}');
        if (questionId == null) return err(res, 400, '缺少 questionId');
        if (req.method === 'POST') {
          const cls = classifySource(questionId); // 收藏时即归档来源（旧收藏靠一键整理回填）
          pdb.prepare('INSERT OR IGNORE INTO favorites (question_id, subject, chapter, group_key, sub_key) VALUES (?, ?, ?, ?, ?)').run(questionId, subject || '', chapter || '', cls.groupKey, cls.subKey);
        } else {
          pdb.prepare('DELETE FROM favorites WHERE question_id = ?').run(questionId);
        }
        return json(res, 200, { ok: true });
      }
      // 笔记分组总览（5 大模块 + 未分类）
      if (pathname === '/api/notes/groups' && req.method === 'GET') {
        const rows = pdb.prepare(`SELECT group_key g, sub_key s, COUNT(*) c FROM notes GROUP BY group_key, sub_key`).all();
        return json(res, 200, buildSourceGroups(rows));
      }
      // 笔记：列表（联表题面；custom- 前缀取 custom_questions，与收藏同构；支持来源归档过滤）
      if (pathname === '/api/notes' && req.method === 'GET') {
        // qid：单条笔记查询（弹层内容兜底：笔记超过预载 200 条时按需取，避免误判「添加笔记」覆盖旧笔记）
        const qid = url.searchParams.get('qid');
        if (qid) {
          const r = pdb.prepare('SELECT question_id, subject, chapter, note, created_at, updated_at FROM notes WHERE question_id = ?').get(String(qid));
          return json(res, 200, {
            list: r ? [{ questionId: r.question_id, subject: r.subject || '', chapter: r.chapter || '', note: r.note || '', time: r.updated_at || r.created_at, content: null, type: null }] : [],
            total: r ? 1 : 0, offset: 0, limit: 1, hasMore: false,
          });
        }
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 50), 1), 200);
        const offset = Math.max(Number(url.searchParams.get('offset') || 0), 0);
        const hasGroup = url.searchParams.has('group');
        const group = url.searchParams.get('group') ?? '';
        const sub = url.searchParams.get('sub') ?? '';
        const groupCond = hasGroup ? 'AND group_key = ?' : '';
        const subCond = sub !== '' ? 'AND sub_key = ?' : '';
        const params = hasGroup ? [group, ...(sub !== '' ? [sub] : []), limit, offset] : [limit, offset];
        const rows = pdb.prepare(`
          SELECT question_id, subject, chapter, note, created_at, updated_at
          FROM notes WHERE 1=1 ${groupCond} ${subCond}
          ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT ? OFFSET ?
        `).all(...params);
        const total = pdb.prepare(`SELECT COUNT(*) n FROM notes WHERE 1=1 ${groupCond} ${subCond}`).get(...(hasGroup ? [group, ...(sub !== '' ? [sub] : [])] : [])).n;
        const list = rows.map((r) => {
          let content = null;
          let type = null;
          if (String(r.question_id).startsWith('custom-')) {
            const cid = Number(String(r.question_id).replace(/^custom-/, ''));
            const cr = pdb.prepare('SELECT prompt, images FROM custom_questions WHERE id = ?').get(cid);
            if (cr) { content = cr.prompt + (parseImages(cr.images).length ? ' [图]' : ''); type = 'custom'; }
          } else {
            const q = qQuestionById.get(r.question_id);
            if (q) { content = q.content; type = q.type; }
          }
          return {
            questionId: r.question_id,
            subject: r.subject,
            chapter: r.chapter,
            note: r.note || '',
            time: r.updated_at || r.created_at,
            content: content ? content.slice(0, 80) : null,
            type,
          };
        });
        return json(res, 200, { list, total, offset, limit, hasMore: offset + list.length < total });
      }
      // 笔记：添加/修改（一题一笔记，已存在则更新 note 与 updated_at）/ 删除
      if (pathname === '/api/notes' && (req.method === 'POST' || req.method === 'DELETE')) {
        const body = await readText(req);
        const { questionId, subject, chapter, note } = JSON.parse(body || '{}');
        if (questionId == null) return err(res, 400, '缺少 questionId');
        if (req.method === 'POST') {
          const text = String(note || '').trim().slice(0, 500); // 与前端 maxlength=500 对齐，防空内容/超长
          if (!text) return err(res, 400, '笔记内容不能为空');
          const cls = classifySource(questionId); // 记笔记时即归档来源（旧笔记靠一键整理回填）
          // String() 绑定：node:sqlite 对 number 绑定 TEXT 列会序列化成 "2137304.0"，统一字符串避免浮点化
          pdb.prepare(`
            INSERT INTO notes (question_id, subject, chapter, note, group_key, sub_key) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(question_id) DO UPDATE SET note = excluded.note, subject = excluded.subject, chapter = excluded.chapter, updated_at = datetime('now','localtime')
          `).run(String(questionId), subject || '', chapter || '', text, cls.groupKey, cls.subKey);
        } else {
          pdb.prepare('DELETE FROM notes WHERE question_id = ?').run(String(questionId));
        }
        return json(res, 200, { ok: true });
      }
      // 判分（粉笔题 + 自定义题 custom- 前缀均支持）
      if (pathname === '/api/check' && req.method === 'POST') {
        const body = await readText(req);
        const { questionId, selected, paperId } = JSON.parse(body || '{}');
        if (questionId == null) return err(res, 400, '缺少 questionId');
        let q = null;
        if (String(questionId).startsWith('custom-')) {
          const cid = Number(String(questionId).replace(/^custom-/, ''));
          const r = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(cid);
          if (r) q = { content: r.prompt, material: r.material || '', options: r.options, answer: r.answer || '', answerIndex: r.answer_index == null ? -1 : Number(r.answer_index), analysis: r.analysis || '', type: 'custom' };
        } else {
          q = readQuestionRow(tikuReader, questionId, paperId);
        }
        if (!q) return err(res, 404, '题目不存在');
        return json(res, 200, checkAnswer(q, selected));
      }
      // ---- 自定义题库（2026-08-15）：批次=一次导入的文件；题目字段与粉笔 questions 同构 ----
      // 导入：建批次 + 批量插题（前端已解析成结构化字段）
      if (pathname === '/api/custom/import' && req.method === 'POST') {
        const body = await readText(req);
        const { name, questions, subject } = JSON.parse(body || '{}');
        if (!name || !Array.isArray(questions) || questions.length === 0) return err(res, 400, '缺少批次名或题目');
        const subj = String(subject || '').trim() || '自定义';
        const ins = pdb.prepare('INSERT INTO custom_questions (batch_id, prompt, material, options, answer, answer_index, analysis, images, material_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        let batchId;
        withTx(() => {
          const tb = pdb.prepare('INSERT INTO custom_batches (name, subject) VALUES (?, ?)').run(String(name).trim(), subj);
          batchId = tb.lastInsertRowid;
          for (const q of questions) {
            ins.run(
              batchId,
              String(q.prompt ?? '').trim(),
              String(q.material ?? ''),
              JSON.stringify(Array.isArray(q.options) ? q.options : []),
              String(q.answer ?? ''),
              q.answer_index == null ? -1 : Number(q.answer_index),
              String(q.analysis ?? ''),
              JSON.stringify(Array.isArray(q.images) ? q.images : []),
              String(q.material_id ?? ''),
            );
          }
        });
        return json(res, 200, { id: Number(batchId), name: String(name).trim(), subject: subj, count: questions.length });
      }
      // 批次列表（含题数）
      if (pathname === '/api/custom/batches' && req.method === 'GET') {
        const rows = pdb.prepare(`
          SELECT b.id, b.name, b.subject, b.created_at,
                 (SELECT COUNT(*) FROM custom_questions c WHERE c.batch_id = b.id) AS count
          FROM custom_batches b ORDER BY b.id DESC
        `).all();
        return json(res, 200, { batches: rows.map((r) => ({ ...r, count: Number(r.count) })) });
      }
      // 批次内题目列表
      if (pathname === '/api/custom/questions' && req.method === 'GET') {
        const batchId = Number(url.searchParams.get('batch_id') || 0);
        if (!batchId) return err(res, 400, '缺少 batch_id');
        const rows = pdb.prepare('SELECT id, batch_id, prompt, material, options, answer, answer_index, analysis, images, material_id FROM custom_questions WHERE batch_id = ? ORDER BY id ASC').all(batchId);
        return json(res, 200, { questions: rows.map((r) => ({ ...r, images: parseImages(r.images), options: JSON.parse(r.options || '[]') })) });
      }
      // 批改名（可同时改科目）
      if (pathname === '/api/custom/batch' && req.method === 'PUT') {
        const body = await readText(req);
        const { id, name, subject } = JSON.parse(body || '{}');
        const nid = Number(id);
        if (!nid || !String(name || '').trim()) return err(res, 400, '缺少 id 或批次名');
        const s = String(subject ?? '').trim();
        if (s) {
          pdb.prepare("UPDATE custom_batches SET name = ?, subject = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(String(name).trim(), s, nid);
        } else {
          pdb.prepare("UPDATE custom_batches SET name = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(String(name).trim(), nid);
        }
        return json(res, 200, { ok: true });
      }
      // 合并批次：把选中的批次题目并入第一个（id 最小）批次，删其余批次
      if (pathname === '/api/custom/batch/merge' && req.method === 'POST') {
        const body = await readText(req);
        const { ids, name } = JSON.parse(body || '{}');
        const idList = (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean);
        if (idList.length < 2) return err(res, 400, '至少选择两个批次');
        const target = Math.min(...idList);
        const others = idList.filter((x) => x !== target);
        withTx(() => {
          for (const o of others) {
            pdb.prepare('UPDATE custom_questions SET batch_id = ? WHERE batch_id = ?').run(target, o);
          }
          for (const o of others) {
            pdb.prepare('DELETE FROM custom_batches WHERE id = ?').run(o);
          }
        });
        if (name && String(name).trim()) {
          pdb.prepare("UPDATE custom_batches SET name = ? WHERE id = ?").run(String(name).trim(), target);
        }
        const cnt = pdb.prepare('SELECT COUNT(*) n FROM custom_questions WHERE batch_id = ?').get(target).n;
        return json(res, 200, { id: target, count: Number(cnt) });
      }
      // 拆分批次：勾选题目移入新批次
      if (pathname === '/api/custom/batch/split' && req.method === 'POST') {
        const body = await readText(req);
        const { batch_id, question_ids, name } = JSON.parse(body || '{}');
        const bid = Number(batch_id);
        const qids = (Array.isArray(question_ids) ? question_ids : []).map(Number).filter(Boolean);
        if (!bid || qids.length === 0) return err(res, 400, '缺少批次或题目');
        const src = pdb.prepare('SELECT name, subject FROM custom_batches WHERE id = ?').get(bid);
        if (!src) return err(res, 404, '批次不存在');
        const splitN = pdb.prepare("SELECT COUNT(*) n FROM custom_batches WHERE name LIKE ?").get(src.name + '-拆分%').n;
        const newName = String(name || '').trim() || `${src.name}-拆分${splitN + 1}`;
        const tb = pdb.prepare('INSERT INTO custom_batches (name, subject) VALUES (?, ?)').run(newName, (src.subject || '自定义').trim() || '自定义');
        const nb = tb.lastInsertRowid;
        withTx(() => {
          for (const qid of qids) {
            pdb.prepare('UPDATE custom_questions SET batch_id = ? WHERE id = ? AND batch_id = ?').run(nb, qid, bid);
          }
        });
        const cnt = pdb.prepare('SELECT COUNT(*) n FROM custom_questions WHERE batch_id = ?').get(nb).n;
        return json(res, 200, { id: Number(nb), name: newName, count: Number(cnt) });
      }
      // 删批次（级联删题）
      if (pathname === '/api/custom/batch' && req.method === 'DELETE') {
        const bid = Number(url.searchParams.get('id') || 0);
        if (!bid) return err(res, 400, '缺少 id');
        withTx(() => {
          pdb.prepare('DELETE FROM custom_questions WHERE batch_id = ?').run(bid);
          pdb.prepare('DELETE FROM custom_batches WHERE id = ?').run(bid);
        });
        return json(res, 200, { ok: true });
      }
      // 改单题
      if (pathname === '/api/custom/question' && req.method === 'PUT') {
        const raw = await readText(req);
        const parsed = JSON.parse(raw || '{}');
        const { id, prompt, material, options, answer, answer_index, analysis, images } = parsed;
        const qid = Number(id);
        if (!qid) return err(res, 400, '缺少 id');
        if (Object.prototype.hasOwnProperty.call(parsed, 'material_id')) {
          // 材料分组接口显式传 material_id：更新之（含清空 = ''）
          pdb.prepare(`
            UPDATE custom_questions SET prompt = ?, material = ?, options = ?, answer = ?, answer_index = ?, analysis = ?, images = ?, material_id = ?
            WHERE id = ?
          `).run(
            String(prompt ?? '').trim(),
            String(material ?? ''),
            JSON.stringify(Array.isArray(options) ? options : []),
            String(answer ?? ''),
            answer_index == null ? -1 : Number(answer_index),
            String(analysis ?? ''),
            JSON.stringify(Array.isArray(images) ? images : []),
            String(parsed.material_id ?? ''),
            qid,
          );
        } else {
          // 普通编辑弹窗未传 material_id：保留原分组
          pdb.prepare(`
            UPDATE custom_questions SET prompt = ?, material = ?, options = ?, answer = ?, answer_index = ?, analysis = ?, images = ?
            WHERE id = ?
          `).run(
            String(prompt ?? '').trim(),
            String(material ?? ''),
            JSON.stringify(Array.isArray(options) ? options : []),
            String(answer ?? ''),
            answer_index == null ? -1 : Number(answer_index),
            String(analysis ?? ''),
            JSON.stringify(Array.isArray(images) ? images : []),
            qid,
          );
        }
        return json(res, 200, { ok: true });
      }
      // 删单题
      if (pathname === '/api/custom/question' && req.method === 'DELETE') {
        const qid = Number(url.searchParams.get('id') || 0);
        if (!qid) return err(res, 400, '缺少 id');
        pdb.prepare('DELETE FROM custom_questions WHERE id = ?').run(qid);
        return json(res, 200, { ok: true });
      }
      // 材料分组/取消分组：同一 material_id 的题刷题时共用一份材料（显示 第 n/m 小问）
      if (pathname === '/api/custom/questions/group' && req.method === 'POST') {
        const body = await readText(req);
        const { ids, action, groupId } = JSON.parse(body || '{}');
        const idList = (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean);
        if (!idList.length) return err(res, 400, '请先勾选题目');
        const exists = pdb.prepare(`SELECT id FROM custom_questions WHERE id IN (${idList.map(() => '?').join(',')})`).all(...idList);
        if (exists.length !== idList.length) return err(res, 404, '部分题目不存在');
        if (action === 'ungroup') {
          pdb.prepare(`UPDATE custom_questions SET material_id = '' WHERE id IN (${idList.map(() => '?').join(',')})`).run(...idList);
          return json(res, 200, { ok: true, action: 'ungroup', count: exists.length });
        }
        const gid = String(groupId || '').trim() || ('g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
        pdb.prepare(`UPDATE custom_questions SET material_id = ? WHERE id IN (${idList.map(() => '?').join(',')})`).run(gid, ...idList);
        return json(res, 200, { ok: true, action: 'group', groupId: gid, count: exists.length });
      }
      // 出题（刷题）：字段映射成粉笔 questions 结构，直接喂 enterQuiz
      if (pathname === '/api/custom/practice' && req.method === 'GET') {
        const bid = Number(url.searchParams.get('batch_id') || 0);
        if (!bid) return err(res, 400, '缺少 batch_id');
        const b = pdb.prepare('SELECT id, name, subject FROM custom_batches WHERE id = ?').get(bid);
        if (!b) return err(res, 404, '批次不存在');
        const bSubj = (b.subject || '自定义').trim() || '自定义';
        // 题量截断（0=全部，max 100）；保护材料组完整：若截断位置处于组中间，向后延伸到组末
        const count = Math.max(0, Math.min(Number(url.searchParams.get('count') || 0), 100));
        const rows = pdb.prepare('SELECT * FROM custom_questions WHERE batch_id = ? ORDER BY id ASC').all(bid);
        const questions = groupCustomPracticeRows(rows, (r) => {
          const { contentHtml, materialHtml } = customQuestionHtml({ ...r, images: parseImages(r.images) });
          return {
            id: `custom-${r.id}`,
            questionId: `custom-${r.id}`,
            content: r.prompt,
            contentHtml,
            material: r.material || '',
            materialHtml,
            options: JSON.parse(r.options || '[]'),
            answer: r.answer || '',
            answerIndex: r.answer_index == null ? -1 : Number(r.answer_index),
            analysis: r.analysis || '',
            type: 'custom',
            subjectName: bSubj,
            batchId: bid,
            chapter: b.name,
          };
        });
        // 自定义题库：单选 chip 直接控制题量时，保留材料组完整（不把一道「第 3/5 小问」单独丢出）
        let out = questions;
        if (count > 0 && questions.length > count) {
          const cut = questions[count - 1];
          let endIdx = count;
          if (cut.groupTotal && cut.groupIndex > 0 && cut.groupIndex < cut.groupTotal - 1) {
            const gid = cut.groupId;
            for (let i = count; i < questions.length; i++) {
              if (questions[i].groupId === gid && questions[i].groupIndex === cut.groupTotal - 1) { endIdx = i + 1; break; }
            }
          }
          out = questions.slice(0, endIdx);
        }
        return json(res, 200, { questions: out, batch: { id: bid, name: b.name, subject: bSubj } });
      }
      // 按材料内容自动分组：相同材料文本归为一组（≥2 题才分组；空材料不参与）
      if (pathname === '/api/custom/questions/auto-group' && req.method === 'POST') {
        const body = await readText(req);
        const { batch_id } = JSON.parse(body || '{}');
        const bid = Number(batch_id);
        if (!bid) return err(res, 400, '缺少 batch_id');
        const rows = pdb.prepare('SELECT id, material FROM custom_questions WHERE batch_id = ? ORDER BY id ASC').all(bid);
        // 归一化：去 HTML 标签、去空白（避免字距空格/换行干扰指纹）
        const norm = (s) => String(s || '').trim().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const groups = new Map(); // norm -> [ids]
        for (const r of rows) {
          const key = norm(r.material);
          if (!key) continue;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(Number(r.id));
        }
        let grouped = 0, groupCount = 0;
        const updates = [];
        for (const [, ids] of groups) {
          if (ids.length < 2) continue;
          const gid = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
          // 每组用独立 gid（避免同批并行时碰撞——极端小概率也兜底）
          updates.push({ ids, gid });
        }
        withTx(() => {
          for (const { ids, gid } of updates) {
            pdb.prepare(`UPDATE custom_questions SET material_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`).run(gid, ...ids);
            grouped += ids.length;
            groupCount++;
          }
        });
        return json(res, 200, { ok: true, grouped, groupCount, total: rows.length });
      }
      // 判分：复用 checkAnswer，写 practice_records（subject='自定义'，chapter=批次名）
      if (pathname === '/api/custom/check' && req.method === 'POST') {
        const body = await readText(req);
        const { questionId, selected, batchId, chapter } = JSON.parse(body || '{}');
        const cid = Number(String(questionId || '').replace(/^custom-/, ''));
        if (!cid) return err(res, 400, '缺少 questionId');
        const q = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(cid);
        if (!q) return err(res, 404, '题目不存在');
        const fq = {
          content: q.prompt,
          material: q.material || '',
          options: q.options,
          answer: q.answer || '',
          answerIndex: q.answer_index == null ? -1 : Number(q.answer_index),
          analysis: q.analysis || '',
          type: 'custom',
        };
        const result = checkAnswer(fq, selected);
        const bm = pdb.prepare('SELECT name, subject FROM custom_batches WHERE id = ?').get(Number(batchId || 0));
        const ch = chapter || (bm && bm.name) || '';
        const subj = (bm && (bm.subject || '').trim()) || '自定义';
        // 自定义题归档固定归「自定义题库」（不分子模块）
        // 注意：is_correct 用 result.ok（result.correct 是正确答案索引数组，恒 truthy，直接复用会把答错记成答对）
        pdb.prepare(`
          INSERT INTO practice_records (question_id, paper_id, subject, chapter, question_type, selected, is_correct, cost_ms, group_key, sub_key)
          VALUES (?, NULL, ?, ?, 0, ?, ?, 0, 'custom', '')
        `).run(questionId, subj, ch, JSON.stringify(selected ?? null), result.ok == null ? null : (result.ok ? 1 : 0));
        return json(res, 200, result);
      }
      // ---- 做题记录（practice.db，服务端跨设备同步） ----
      // 界面和两端复用记录路由。只给记录接口开放与本地对应的读写操作。
      if ((req.method==='GET' && ['/api/essays', '/api/essays/stats'].includes(pathname)) ||
          (req.method==='POST' && pathname==='/api/essays') ||
          (req.method==='GET' && /^\/api\/records\/(stats|papers|chapters|kp-done|weekly|study-payload|wrong(?:\/groups)?)$/.test(pathname)) ||
          (req.method==='POST' && ['/api/check/batch','/api/records','/api/records/batch','/api/records/prune-stale'].includes(pathname)) ||
          (req.method==='DELETE' && pathname==='/api/records/wrong')) {
        try {
          const raw=await readText(req,1024*1024);
          if(req.method!=='GET' && raw)JSON.parse(raw);
          if(req.method==='DELETE' && !raw)return err(res,400,'请指定要移出的错题');
          const result=await handleRecords(pathname+url.search,{method:req.method,body:raw});
          return json(res,200,result);
        } catch(error) { return err(res,error.status===413?413:400,error.message); }
      }
      // 一键整理：错题本/收藏/笔记 全部按题目真实来源重新归档（幂等可重复；老用户历史数据回填 group_key/sub_key）
      if (pathname === '/api/organize' && req.method === 'POST') {
        const body = await readText(req);
        const { target } = JSON.parse(body || '{}');
        const tables = {
          wrong: { table: 'practice_records', where: ' WHERE is_correct = 0 AND archived = 0' },
          favorites: { table: 'favorites', where: '' },
          notes: { table: 'notes', where: '' },
        };
        const t = tables[target];
        if (!t) return err(res, 400, 'target 应为 wrong / favorites / notes');
        const rows = pdb.prepare(`SELECT id, question_id, group_key, sub_key FROM ${t.table}${t.where} ORDER BY id`).all();
        const groupCount = new Map();
        let fixed = 0;
        const updates = [];
        for (const r of rows) {
          const c = classifySource(r.question_id);
          const gk = c.groupKey ?? '';
          const sk = c.subKey ?? '';
          groupCount.set(gk, (groupCount.get(gk) || 0) + 1);
          if (gk !== (r.group_key || '') || sk !== (r.sub_key || '')) {
            updates.push([gk, sk, r.id]);
            fixed++;
          }
        }
        const upd = pdb.prepare(`UPDATE ${t.table} SET group_key = ?, sub_key = ? WHERE id = ?`);
        withTx(() => { for (const [gk, sk, id] of updates) upd.run(gk, sk, id); });
        const groups = [...groupCount.entries()]
          .map(([key, count]) => ({ key, name: sourceGroupName(key), count }))
          .sort((a, b) => SOURCE_GROUPS.findIndex((g) => g.key === a.key) - SOURCE_GROUPS.findIndex((g) => g.key === b.key));
        return json(res, 200, { ok: true, target, total: rows.length, fixed, groups });
      }
      // 最近记录（答题历史）
      if (pathname === '/api/records/recent' && req.method === 'GET') {
        const rows = pdb.prepare(`
          SELECT id, question_id, subject, chapter, is_correct, cost_ms, created_at
          FROM practice_records ORDER BY id DESC LIMIT 50
        `).all();
        return json(res, 200, rows);
      }
      // ---- AI 智能体配置 ----
      // 列表（key 脱敏）
      if (pathname === '/api/ai/agents' && req.method === 'GET') {
        return json(res, 200, listAgents(true));
      }
      // 单个配置（脱敏：与列表一致，改 key 走 PUT；完整 key 仅服务端内部使用）
      if (pathname.match(/^\/api\/ai\/agents\/\d+$/) && req.method === 'GET') {
        const id = Number(pathname.split('/')[4]);
        const a = getAgent(id);
        if (!a) return err(res, 404, 'AI 不存在');
        const k = String(a.api_key || '');
        if (k) {
          a.api_key_masked = '****';
          a.api_key = '';
        }
        return json(res, 200, a);
      }
      // 更新配置（热更新：只更新传入字段，prompt/skill 变更自动存历史；
      // prompt/skill 变化会清空题目解析缓存，否则改完提示词看到的还是旧解析）
      if (pathname.match(/^\/api\/ai\/agents\/\d+$/) && req.method === 'PUT') {
        const id = Number(pathname.split('/')[4]);
        const body = await readText(req);
        const fields = JSON.parse(body || '{}');
        const r = updateAgent(id, fields);
        if (r.error) return err(res, 400, r.error);
        if (r.promptChanged) {
          const n = pdb.prepare('DELETE FROM ai_explains').run().changes;
          if (n > 0) console.log(`[ai] prompt/skill 变更，已清空 ${n} 条题目解析缓存`);
        }
        return json(res, 200, { ok: true, promptChanged: !!r.promptChanged, agent: listAgents(true).find((a) => a.id === id) });
      }
      // 手动清空题目解析缓存
      if (pathname === '/api/ai/explain-cache' && req.method === 'DELETE') {
        const n = pdb.prepare('DELETE FROM ai_explains').run().changes;
        return json(res, 200, { ok: true, cleared: n });
      }
      // 模型列表代理（Web 浏览器直连第三方网关被 CORS 拦截时的兜底；
      // 服务端 node fetch 无 CORS；App 端走 CapacitorHttp 直连无需此代理）
      if (pathname === '/api/ai/models-proxy' && req.method === 'POST') {
        const body = await readText(req);
        const { baseUrl, apiKey } = JSON.parse(body || '{}');
        let base = String(baseUrl || '').trim().replace(/\/+$/, '');
        if (!aiUrl(base)) return err(res,400,urlMessage);
        base = base.replace(/\/chat\/completions$/, '');
        const cands = [`${base}/models`];
        if (!/\/v1$/.test(base)) cands.push(`${base}/v1/models`);
        let lastErr = '';
        for (const u of cands) {
          try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 30000);
            const resp = await fetch(u, {redirect:'error',
              headers: { Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
              signal: ctrl.signal,
            });
            clearTimeout(t);
            const text = await resp.text();
            if (resp.ok) {
              try {
                const data = JSON.parse(text);
                if (Array.isArray(data.data)) return json(res, 200, data);
              } catch {}
              return err(res, 400, '接口返回了非预期格式');
            }
            if (resp.status === 401 || resp.status === 403) return err(res, 401, `HTTP ${resp.status}：请先填写正确的 API Key`);
            lastErr = `HTTP ${resp.status}：${text.slice(0, 150)}`;
          } catch (e) {
            lastErr = `网络错误：${e.message}`;
          }
        }
        return err(res, 400, lastErr || '获取模型列表失败');
      }
      // 版本历史
      if (pathname.match(/^\/api\/ai\/agents\/\d+\/history$/) && req.method === 'GET') {
        const id = Number(pathname.split('/')[4]);
        return json(res, 200, getHistory(id));
      }
      // 测试调用（用当前配置真实调用一次 LLM）
      if (pathname.match(/^\/api\/ai\/agents\/\d+\/test$/) && req.method === 'POST') {
        const id = Number(pathname.split('/')[4]);
        const body = await readText(req);
        const { content } = JSON.parse(body || '{}');
        const agent = getAgent(id);
        if (!agent) return err(res, 404, 'AI 不存在');
        const userContent = content || '（测试）请用一句话介绍你的职责，并说明你准备好了。';
        const r = await callAgent(agent, userContent);
        if (r.error) return json(res, 200, { ok: false, error: r.error });
        return json(res, 200, { ok: true, content: r.content });
      }
      // ---- 技能库（用户导入技能包；App 端同构路由见 public/local-handler.js） ----
      // 列表（不含 text 全文；附 inUse 引用标记）
      if (pathname === '/api/skills' && req.method === 'GET') {
        return json(res, 200, listUserSkills());
      }
      // 新增/覆盖技能（同名 = 覆盖）；被智能体引用时清空解析缓存（覆盖前的旧技能内容仍在缓存里）
      if (pathname === '/api/skills' && req.method === 'POST') {
        const body = await readText(req);
        const r = addUserSkill(JSON.parse(body || '{}'));
        if (r.error) return err(res, 400, r.error);
        if (r.referenced) {
          const n = pdb.prepare('DELETE FROM ai_explains').run().changes;
          if (n > 0) console.log(`[skills] 技能「${r.name}」被智能体引用，已清空 ${n} 条题目解析缓存`);
        }
        return json(res, 200, { ok: true, name: r.name, replaced: r.replaced, referenced: r.referenced });
      }
      // 删除技能（被引用智能体的 skill 字段保留原值，解析回落纯文本 → 清缓存避免旧解析残留）
      if (pathname.match(/^\/api\/skills\/[^/]+$/) && req.method === 'DELETE') {
        const name = decodeURIComponent(pathname.split('/')[3]);
        const r = deleteUserSkill(name);
        if (r.error) return err(res, 400, r.error);
        const n = pdb.prepare('DELETE FROM ai_explains').run().changes;
        if (n > 0) console.log(`[skills] 删除技能「${name}」，已清空 ${n} 条题目解析缓存`);
        return json(res, 200, r);
      }
      // URL 代理拉取（Web 浏览器直连被 CORS 挡住时的兜底；App 端走 CapacitorHttp 直连无此问题）
      if (pathname === '/api/skills/fetch' && req.method === 'POST') {
        const body = await readText(req);
        const { url } = JSON.parse(body || '{}');
        const u = String(url || '').trim();
        if (!serviceUrl(u,{query:true}))return err(res,400,'仅支持 HTTPS 下载链接');
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 30000);
          const resp = await fetch(u, { signal: ctrl.signal, redirect: 'follow' });
          clearTimeout(t);
          if (!resp.ok) return err(res, 400, `拉取失败：HTTP ${resp.status}`);
          const contentLength = Number(resp.headers.get('content-length') || 0);
          if (contentLength > 20 * 1024 * 1024) return err(res, 400, '文件过大（>20MB）');
          const buf = Buffer.from(await resp.arrayBuffer());
          if (buf.length > 20 * 1024 * 1024) return err(res, 400, '文件过大（>20MB）');
          const contentType = String(resp.headers.get('content-type') || '');
          const isZip = /zip|octet-stream/i.test(contentType) || (buf[0] === 0x50 && buf[1] === 0x4b);
          const isJson = /json/i.test(contentType);
          const filename = decodeURIComponent(String(u).split('/').pop().split('?')[0] || '');
          return json(res, 200, {
            kind: isZip ? 'zip' : (isJson ? 'json' : 'text'),
            data: isZip ? buf.toString('base64') : buf.toString('utf8'),
            filename,
          });
        } catch (e) {
          return err(res, 400, `拉取失败：${e.message}`);
        }
      }
      // 行测 AI 解析（真实调用行测解析 AI，按题目 + 作答情况生成解析）
      // 围绕当前题目的追问（带题目、答案、解析和对话历史）
      if (pathname === '/api/ai/chat' && req.method === 'POST') {
        const rawChat = await readText(req);
        const body = JSON.parse(rawChat || '{}');
        const agent = getAgent('xingce-explainer');
        if (!agent || !agent.api_key) return json(res, 200, { notice: '行测解析 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。', content: null });
        let q = null;
        const qd = body.questionData;
        if (qd && String(qd.content || '').trim()) {
          q = { content: String(qd.content), options: JSON.stringify(Array.isArray(qd.options) ? qd.options : []), answer: String(qd.answer || ''), analysis: String(qd.analysis || ''), material: String(qd.material || '') };
        } else if (body.questionId != null) {
          q = readQuestionRow(tikuReader,body.questionId,body.paperId);
        }
        if (!q) return err(res, 404, '题目不存在，无法继续追问');
        const strip = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
        const opts = (() => { try { return JSON.parse(q.options || '[]'); } catch { return []; } })();
        const lines = [`【题目】${strip(q.content).slice(0, 3000)}`];
        opts.forEach((o, i) => lines.push(`${String.fromCharCode(65 + i)}. ${strip(o)}`));
        lines.push(`【正确答案】${q.answer || '未提供'}`);
        if (q.analysis) lines.push(`【题库解析】${strip(q.analysis).slice(0, 3000)}`);
        if (body.explanation) lines.push(`【之前的 AI 讲解】${String(body.explanation).slice(0, 4000)}`);
        if (q.material) lines.push(`【材料】${strip(q.material).slice(0, 3000)}`);
        const history = (Array.isArray(body.messages) ? body.messages : [])
          .filter((m) => m && m.content).slice(-8)
          .map((m) => `${m.role === 'assistant' ? 'AI' : '考生'}：${String(m.content).slice(0, 1200)}`).join('\n');
        if (history) lines.push(`【对话记录】\n${history}`);
        lines.push('请只回答考生最后一个问题：不要重复整题解析，结合题目/选项/解析说明；信息不足时明确指出，不要编造；可用分点。');
        const r = await callAgent(agent, lines.join('\n'));
        if (r.error) return json(res, 200, { notice: r.error, content: null });
        return json(res, 200, { content: r.content });
      }
      if (pathname === '/api/ai/explain' && req.method === 'POST') {
        const body = await readText(req);
        const { questionId, paperId, selected, correct, questionData } = JSON.parse(body || '{}');
        if (questionId == null && !(questionData && (questionData.content || questionData.prompt))) return err(res, 400, '缺少 questionId');
        const agent = getAgent('xingce-explainer');
        if (!agent || !agent.api_key) {
          return json(res, 200, {
            notice: '行测解析 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。',
            content: null,
          });
        }
        // 题目来源：custom 题（前端直接带 questionData，或 custom- 前缀查自定义库）优先；粉笔题查 tiku
        let q = null;
        let customMaterial = '';
        if (questionData && String(questionData.content || questionData.prompt || '').trim()) {
          const pText = String(questionData.content || questionData.prompt || '').trim();
          customMaterial = String(questionData.material || '').trim();
          q = {
            content: pText,
            contentHtml: pText + (customMaterial ? `<p>【材料】</p>${customMaterial}` : ''),
            options: JSON.stringify(Array.isArray(questionData.options) ? questionData.options : []),
            answer: String(questionData.answer ?? ''),
            answerIndex: questionData.answerIndex == null ? -1 : Number(questionData.answerIndex),
            chapter: '自定义题库',
          };
        } else if (String(questionId).startsWith('custom-')) {
          const cid = Number(String(questionId).replace(/^custom-/, ''));
          const cr = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(cid);
          if (cr) {
            customMaterial = String(cr.material || '').trim();
            q = {
              content: cr.prompt,
              contentHtml: cr.prompt + (customMaterial ? `<p>【材料】</p>${customMaterial}` : ''),
              options: cr.options || '[]',
              answer: cr.answer || '',
              answerIndex: cr.answer_index == null ? -1 : Number(cr.answer_index),
              chapter: '自定义题库',
            };
          }
        } else {
          q = readQuestionRow(tikuReader, questionId, paperId);
        }
        if (!q) return err(res, 404, '题目不存在');
        // 缓存键：题 + 作答（selected/correct 归一化；同一题同一作答只调一次 LLM）
        const selKey = JSON.stringify([q.paperId ?? null, selected == null ? null : [selected].flat()]);
        const cacheable = !questionData && !String(questionId).startsWith('custom-');
        const corKey = correct == null ? 'none' : (correct ? 'true' : 'false');
        const hit = cacheable && pdb.prepare('SELECT content, image_note, model FROM ai_explains WHERE question_id = ? AND selected = ? AND correct = ?')
          .get(questionId, selKey, corKey);
        if (hit) {
          return json(res, 200, {
            notice: '解析完成（已缓存，秒回）',
            content: hit.content,
            imageNote: hit.image_note,
            model: hit.model,
            cached: true,
          });
        }
        const opts = JSON.parse(q.options || '[]');
        const LETTERS = 'ABCDEFGH';
        // 多选判定与 checkAnswer 对齐：JSON 数组（"[0,1,3]"）或逗号分隔数字（"0,1,3"）
        const _a = String(q.answer || '').trim();
        const isMulti = _a.startsWith('[') || (/^[\d,\s]+$/.test(_a) && _a.includes(','));
        // 图片 URL 归一化：粉笔题库大量使用协议相对地址（//host/...），需补 https: 才能下载
        const normImgUrl = (u) => (/^\/\//.test(u) ? 'https:' + u : u);
        // 材料补充：资料分析/片段阅读等材料题，把材料原文带进 prompt（数据在材料里，题干只是问题）
        // 同时提取材料里的图表图片 URL —— 图表数字是解题关键，交给识图转写
        let materialText = '';
        let materialImgUrls = [];
        let materialImgCount = 0;
        let materialImgOk = 0;
        try {
          const mm = !q.material && q.subject && pdb.prepare('SELECT material_id FROM q_material_map WHERE subject = ? AND question_id = ? ORDER BY material_id LIMIT 1').get(q.subject, questionId);
          if (q.material || mm?.material_id != null) {
            const mt = q.material ? {content:q.material} : pdb.prepare('SELECT content FROM q_materials WHERE subject = ? AND material_id = ? LIMIT 1').get(q.subject, mm.material_id);
            if (mt && mt.content) {
              materialImgCount = (mt.content.match(/<img/g) || []).length;
              const mimgRe = /<img[^>]+src=["']([^"']+)["']/g;
              let mim;
              while ((mim = mimgRe.exec(mt.content)) !== null) {
                const mu = normImgUrl(mim[1]);
                if (/^https?:\/\//i.test(mu)) materialImgUrls.push(mu);
              }
              materialText = mt.content
                .replace(/<br\s*\/?>/gi, '\n')
                .replace(/<[^>]+>/g, '')
                .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
                .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
              if (materialText.length > 6000) materialText = materialText.slice(0, 6000) + '\n…（材料过长已截断）';
            }
          }
        } catch {}
        // 自定义题库的材料直接带进 prompt（不落 tiku 材料表）
        if (customMaterial) {
          materialText = customMaterial.slice(0, 6000) + (customMaterial.length > 6000 ? '\n…（材料过长已截断）' : '');
        }
        const isJudgment = !opts.length && !isMulti; // 判断题（无选项）
        // 提取图片 URL（contentHtml 与选项中的 <img>）
        const imgUrls = [];
        const imgRe = /<img[^>]+src=["']([^"']+)["']/g;
        let im;
        while ((im = imgRe.exec(q.contentHtml || '')) !== null) imgUrls.push(normImgUrl(im[1]));
        for (const o of opts) {
          const om = String(o).match(/<img[^>]+src=["']([^"']+)["']/);
          if (om) imgUrls.push(normImgUrl(om[1]));
        }
        const hasImage = imgUrls.length > 0 || materialImgUrls.length > 0;
        // 含图题：先调「识图转写员」（多模态视觉模型，如 GLM-4.1V-Thinking-Flash）把图片转成文字
        let imageNote = '';
        if (hasImage) {
          const downloads = await Promise.all(imgUrls.slice(0, 4).map(async (u) => {
            try {
              const source=pictureReference(u);
              if(!source)return null;
              const ctrl = new AbortController();
              const t = setTimeout(() => ctrl.abort(), 10000);
              const r = await fetch(source.href, { signal:ctrl.signal, redirect:'error' });
              clearTimeout(t);
              if (!r.ok) return null;
              const len = parseInt(r.headers.get('content-length') || '0', 10);
              if (len > 5 * 1024 * 1024) return null; // 预检超大图
              const buf = Buffer.from(await r.arrayBuffer());
              if (buf.length > 5 * 1024 * 1024) return null; // 单图 ≤ 5MB
              return { url: u, mime: r.headers.get('content-type') || 'image/jpeg', b64: buf.toString('base64'), size: buf.length };
            } catch { return null; }
          }));
          const matDownloads = await Promise.all(materialImgUrls.slice(0, 3).map(async (u) => {
            try {
              const source=pictureReference(u);
              if(!source)return null;
              const ctrl = new AbortController();
              const t = setTimeout(() => ctrl.abort(), 10000);
              const r = await fetch(source.href, { signal:ctrl.signal, redirect:'error' });
              clearTimeout(t);
              if (!r.ok) return null;
              const len = parseInt(r.headers.get('content-length') || '0', 10);
              if (len > 5 * 1024 * 1024) return null; // 预检超大图
              const buf = Buffer.from(await r.arrayBuffer());
              if (buf.length > 5 * 1024 * 1024) return null; // 单图 ≤ 5MB
              return { url: u, mime: r.headers.get('content-type') || 'image/jpeg', b64: buf.toString('base64'), size: buf.length };
            } catch { return null; }
          }));
          materialImgOk = matDownloads.filter(Boolean).length;
          const imgs = [...downloads, ...matDownloads].filter(Boolean);
          if (imgs.length) {
            const imgAgent = getAgent('image-reader');
            const {model='glm-4v-flash',api_key:key,base_url:baseUrl}=visionAgent(imgAgent,agent);
            const v = await callVision(key, baseUrl, model, imgs);
            imageNote = v.content
              ? `【图片转写（AI 识图）】\n${v.content}`
              : `【图片转写失败】${v.error || '未知错误'}。图片链接：${imgs.map((i) => i.url).join('、')}`;
          }
        }
        // 材料图表提示：根据识图转写结果决定是"已提供数据"还是"无法读取"
        if (materialImgCount) {
          const note = (materialImgOk > 0 && imageNote)
            ? `\n（本题材料含 ${materialImgCount} 张图表图片，其数据已由下方 AI 识图转写提供）`
            : `\n（本题材料含 ${materialImgCount} 张图表图片，图片数据无法直接读取，请结合题干与材料文字数据推理；若文字数据不足以解题，请如实说明，切勿编造数字）`;
          materialText += note;
        }
        // 正确答案文本（单选/多选/判断）
        let correctText = '';
        if (isJudgment) {
          const a = Number(q.answer);
          correctText = a === 1 ? '正确' : '错误';
        } else if (isMulti) {
          const correctArr = _a.startsWith('[') ? JSON.parse(_a).map(Number) : _a.split(',').map(Number);
          correctText = correctArr.map((i) => `${LETTERS[i]}、${opts[i]}`).join('  ');
        } else if (q.answerIndex != null && q.answerIndex >= 0) {
          correctText = `${LETTERS[q.answerIndex]}、${opts[q.answerIndex] || ''}`;
        } else {
          correctText = '（无标准答案）';
        }
        // 用户选择文本
        let selectedText = '未作答';
        if (selected != null) {
          const sel = Array.isArray(selected) ? selected.map(Number) : [Number(selected)];
          selectedText = isJudgment
            ? (sel[0] === 1 ? '正确' : '错误')
            : sel.map((i) => `${LETTERS[i]}、${opts[i] || ''}`).join('  ');
        }
        // （材料查询与图表图片提取已提前到图片处理之前）
        const prompt = `【所属模块】${q.chapter || '未分类'}\n【题型】${isJudgment ? '判断' : isMulti ? '多选' : '单选'}${hasImage ? '（含图片/图形）' : '（纯文字）'}${materialText ? '（材料题）' : ''}\n【题干】${q.content}\n${opts.length ? `【选项】\n${opts.map((o, i) => `${LETTERS[i]}、${o}`).join('\n')}\n` : ''}${materialText ? `【材料】\n${materialText}\n` : ''}【正确答案】${correctText}\n【用户选择】${selectedText}${correct != null ? `\n【用户回答${correct ? '正确' : '错误'}】` : ''}${imageNote ? `\n${imageNote}\n（以上是 AI 识图转写的图片内容，请基于它解答图形/图表部分）` : ''}${hasImage && !imageNote ? '\n【注意】本题含图片但识图失败，你无法查看图片。请如实说明并提示用户结合题目原图，切勿猜测图形内容。' : ''}\n\n请解析这道题，输出以下结构：\n1. 【考点】本题考察的核心知识点\n2. 【正确项解析】为什么选这个答案\n3. 【错误项排除】其他选项为什么错（判断题/材料题可省略）\n4. 【解题技巧】这类题目的通用解法与避坑提醒\n语言简洁，面向备考学生。`;
        const r = await callAgent(agent, prompt);
        if (r.error) return json(res, 200, { notice: r.error, content: null });
        // 落库缓存：同一题同一作答下次秒回，不重复花钱
        try {
          if (cacheable) pdb.prepare('INSERT OR REPLACE INTO ai_explains (question_id, selected, correct, content, image_note, model) VALUES (?, ?, ?, ?, ?, ?)')
            .run(questionId, selKey, corKey, r.content, imageNote || null, agent.model || '');
        } catch {}
        return json(res, 200, { notice: '解析完成', content: r.content, imageNote: imageNote || null, cached: false });
      }
      // ---- 识图导入作答（OCR）：拍照/上传答案图片 → 视觉AI 识别成文字 ----
      if (pathname === '/api/ai/ocr' && req.method === 'POST') {
        const body = await readText(req);
        const { image, subject } = JSON.parse(body || '{}'); // data:image/...;base64,xxx
        if (!image || !image.startsWith('data:image')) return err(res, 400, '缺少图片（data URL）');
        const m = image.match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
        if (!m) return err(res, 400, '图片格式不正确');
        const buf = Buffer.from(m[2], 'base64');
        if (buf.length > 8 * 1024 * 1024) return err(res, 400, '图片过大（≤8MB）');
        // 2026-08-15：识图统一走合并后的「识图转写员」（image-reader），申论/综应手写作答与行测图形图表同用一模型
        const imgAgent = getAgent('image-reader');
        const agent = getAgent('xingce-explainer') || {};
        const {model='glm-4v-flash',api_key:key,base_url:baseUrl}=visionAgent(imgAgent,agent);
        if (!key || !baseUrl) {
          return json(res, 200, { notice: '识图 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。', text: null });
        }
        const v = await callVision(key, baseUrl, model, [{
          mime: m[1],
          b64: m[2],
          url: '(上传图片)',
          size: buf.length,
        }], 'ocr');
        if (v.error) return json(res, 200, { notice: v.error, text: null });
        return json(res, 200, { notice: '识别完成', text: v.content });
      }
      // ---- 自定义题库：题目筛选整理（custom-question-parser） ----
      // 纯文本 → 文本模型结构化；带图片 → 视觉模型直接看图出结构化 JSON（AI 优先，失败自动降级 OCR→文本结构化）
      if (pathname === '/api/ai/structure' && req.method === 'POST') {
        const body = await readText(req);
        const { text, image } = JSON.parse(body || '{}');
        const agent = getAgent('custom-question-parser');
        if (!agent) return json(res, 200, { notice: '题目解析员未启用，请到 AI 设置页配置', text: null });
        const hasImage = String(image || '').startsWith('data:image');
        if (!hasImage && !String(text || '').trim()) return err(res, 400, '缺少文本或图片');
        if (hasImage) {
          const m = String(image).match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
          if (!m) return err(res, 400, '图片格式不正确');
          const buf = Buffer.from(m[2], 'base64');
          if (buf.length > 8 * 1024 * 1024) return err(res, 400, '图片过大（≤8MB）');
          if (!agent.api_key || !agent.base_url) {
            return json(res, 200, { notice: '解析 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。', text: null });
          }
          const img = { mime: m[1], b64: m[2], url: '(上传图片)', size: buf.length };
          // AI 优先：视觉模型直接看图理解整张图片
          const v = await callVision(agent.api_key, agent.base_url, agent.model, [img], 'structure');
          if (v.content) return json(res, 200, { notice: '解析完成', text: v.content });
          // 降级：OCR 转文字 → 文本模型结构化
          const ocr = await callVision(agent.api_key, agent.base_url, agent.model, [img], 'ocr');
          if (ocr.error) return json(res, 200, { notice: v.error || ocr.error, text: null });
          const r = await callAgent(agent, ocr.content);
          if (r.error) return json(res, 200, { notice: r.error, text: null });
          return json(res, 200, { notice: '解析完成', text: r.content });
        }
        // 纯文本：空 key 快速失败（与图片分支一致；勿用空 key 调网关挂起 90s+）
        if (!agent.api_key || !agent.base_url) {
          return json(res, 200, { notice: '解析 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。', text: null });
        }
        const r = await callAgent(agent, String(text));
        if (r.error) return json(res, 200, { notice: r.error, text: null });
        return json(res, 200, { notice: '解析完成', text: r.content });
      }
      // ---- 申论材料：查缓存 / 懒提取（PDF → Chrome 渲染 → GLM OCR） ----
      const findPdfForPaper = (paperId) => {
        const p = db.prepare('SELECT subjectName, category, name FROM papers WHERE id = ?').get(paperId);
        if (!p) return null;
        const dir = path.join(outDir, p.subjectName, p.category || '');
        if (!fs.existsSync(dir)) return null;
        const clean = String(p.name ?? `paper-${paperId}`).replace(/[/\\:*?"<>|]/g, '_');
        const pdf = path.join(dir, clean + '.pdf');
        return fs.existsSync(pdf) ? pdf : null;
      };
      if (pathname === '/api/ai/material' && req.method === 'GET') {
        const paperId = Number(new URL(req.url, 'http://x').searchParams.get('paperId') || 0);
        if (!paperId) return err(res, 400, '缺少 paperId');
        // 新分块库优先（materials.db：材料1..N）
        if (mdb) {
          const blocks = mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(paperId);
          if (blocks.length) {
            const text = blocks.map((b) => `${b.title}\n${b.text}`).join('\n\n');
            return json(res, 200, { text, blocks, cached: true, source: 'materials.db' });
          }
        }
        // 缓存命中（旧 practice.db 整卷）
        const cached = pdb.prepare('SELECT text, updated_at FROM materials WHERE paper_id = ?').get(paperId);
        if (cached) return json(res, 200, { text: cached.text, cached: true, updatedAt: cached.updated_at });
        // 未缓存 → 找 PDF 现场提取
        const pdf = findPdfForPaper(paperId);
        if (!pdf) return json(res, 200, { text: null, notice: '该试卷暂无 PDF（材料未采集），无法提取给定材料' });
        try {
          const text = await extractMaterialFromPdf(pdf);
          if (!text.trim()) return json(res, 200, { text: null, notice: '材料提取为空' });
          pdb.prepare('INSERT OR REPLACE INTO materials (paper_id, subject, name, text, pages) VALUES (?, ?, ?, ?, ?)')
            .run(paperId, db.prepare('SELECT subjectName FROM papers WHERE id = ?').get(paperId)?.subjectName || '', '', text, 0);
          return json(res, 200, { text, cached: false });
        } catch (e) {
          return json(res, 200, { text: null, notice: `材料提取失败：${e.message.slice(0, 80)}` });
        }
      }
      // 申论 AI 批改（真实调用申论批改 AI）
      if (pathname === '/api/ai/grade' && req.method === 'POST') {
        const body = await readText(req);
        const { questionId, paperId, content, material } = JSON.parse(body || '{}');
        const agent = getAgent('shenlun-grader');
        if (!agent || !agent.api_key) {
          return json(res, 200, {
            notice: '申论/综应批改 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。',
            score: null,
          });
        }
        const q = questionId ? readQuestionRow(tikuReader, questionId, paperId) : null;
        if (questionId && !q) return err(res, 404, '题目不存在或与试卷不符');
        // 从题干提取分值（如"（15分）"）
        const scoreMatch = (q?.content || '').match(/[（(]\s*(\d{1,2})\s*分\s*[）)]/);
        const fullScore = scoreMatch ? scoreMatch[1] : null;
        // 自动关联给定材料（优先请求参数，其次查材料缓存）
        let materialText = material || q?.material || '';
        let materialFrom = material ? 'request' : null;
        if (!materialText && q && q.paperId) {
          // 新分块库优先（按题干引用的"给定资料N"精确取块；否则全卷合并）
          if (mdb) {
            const blocks = mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(q.paperId);
            if (blocks.length) {
              const refs = [...(q.content || '').matchAll(/给定资料\s*[一二三四五六七八九十\d]+/g)].map((m) => m[0]);
              const wanted = refs.length ? refs.map((r) => r.replace(/给定资料\s*/, '')) : null;
              const picked = wanted
                ? blocks.filter((b) => wanted.includes(b.title.replace(/材料/, '')))
                : blocks;
              materialText = (picked.length ? picked : blocks).map((b) => `${b.title}\n${b.text}`).join('\n\n');
              materialFrom = wanted ? 'materials.db:ref' : 'materials.db:all';
            }
          }
          if (!materialText) {
            const cached = pdb.prepare('SELECT text FROM materials WHERE paper_id = ?').get(q.paperId);
            if (cached) { materialText = cached.text; materialFrom = 'cache'; }
          }
          // 综应等主观题：材料可能走 practice.db 的 q_material_map → q_materials（申论 PDF 体系查不到时回退）
          if (!materialText) {
            try {
              const mm = pdb.prepare('SELECT material_id FROM q_material_map WHERE subject = ? AND question_id = ? ORDER BY material_id LIMIT 1').get(q.subject,questionId);
              if (mm && mm.material_id != null) {
                const mt = pdb.prepare('SELECT content FROM q_materials WHERE subject = ? AND material_id = ? LIMIT 1').get(q.subject,mm.material_id);
                if (mt && mt.content) {
                  materialText = mt.content
                    .replace(/<br\s*\/?>/gi, '\n')
                    .replace(/<[^>]+>/g, '')
                    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
                    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
                  materialFrom = 'q_materials';
                }
              }
            } catch {}
          }
        }
        const prompt = `你是一名严格的申论/综应阅卷官，请按要点采分制批改。\n【题目要求】${q ? q.content : '(未提供题目)'}${fullScore ? `\n【满分】${fullScore} 分` : ''}${materialText ? `\n【给定材料】\n${materialText.slice(0, 8000)}\n` : '\n【注意】本题给定材料暂未关联，请基于题目要求评卷，并在结论中说明这一点。'}【用户作答】${content || '(空)'}\n\n评分必须按【满分】口径（禁止按 100 分制），先定档再给分（小题一档顶格 90%、大作文一类文顶格 80%）；不得编造考试统计、考场数据或题目出处；无官方评分细则时不得声称"漏某点固定扣 X 分"。\n\n请严格按以下格式输出批改结果：\n【总分】X/${fullScore || '满分'} 分\n【评分明细】逐条列出得分点与失分点（结合给定材料核对要点）\n【优点】2-3 条\n【不足】2-3 条，指出与题目要求及材料要点的差距\n【修改建议】具体、可操作的改进意见（针对内容、结构、语言）\n【参考思路】简要给出本题的答题思路/要点方向\n语言专业、中肯，面向备考学生。`;
        const r = await callAgent(agent, prompt);
        // 批改记录落库（主观题 is_correct=NULL，计入做题数但不计正确率）
        if (questionId && q) {
          try {
            const p = db.prepare('SELECT subjectName FROM papers WHERE id = ?').get(q.paperId);
            const cg = classifySource(questionId);
            pdb.prepare(`
              INSERT INTO practice_records (question_id, paper_id, subject, chapter, question_type, selected, is_correct, cost_ms, group_key, sub_key)
              VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)
            `).run(questionId, q.paperId, p?.subjectName || '', q.chapter || '', q.type, JSON.stringify({ answer: content }), cg.groupKey, cg.subKey);
          } catch { /* 落库失败不影响批改 */ }
        }
        if (r.error) return json(res, 200, { notice: r.error, score: null });
        return json(res, 200, { notice: '批改完成', score: null, result: r.content, fullScore });
      }
      return err(res, 404, '接口不存在');
    } catch (e) {
      if(e.status===413) return err(res,413,'请求内容超过限制');
      if(e instanceof SyntaxError) return err(res,400,'请求格式有误');
      console.error('处理本地请求失败', e.code || e.name);
      return err(res,500,'处理请求失败，请检查本机服务日志');
    }
  }

  if(!['GET','HEAD'].includes(req.method))return err(res,405,'请求方法无效');
  let file;
  try { file=publicFile(PUBLIC_DIR,pathname); } catch { file=null; }
  if(!file)return err(res,404,'文件不存在');
  const ext=path.extname(file).toLowerCase();
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  if(req.method==='HEAD')return res.end();
  const stream=fs.createReadStream(file);
  stream.on('error',()=>res.headersSent ? res.destroy() : err(res,404,'无法读取文件'));
  res.on('close',()=>stream.destroy());
  stream.pipe(res);
});

server.listen(PORT, HOST, () => {
  if(testing) {
    process.on('disconnect',()=>server.close(()=>process.exit(0)));
    process.send({port:server.address().port,inMemory:PRACTICE_DB===':memory:' &&
      pdb.prepare('PRAGMA database_list').get().file===''});
  }
  console.log(`✅ 考公刷题服务已启动: http://${HOST}:${server.address().port}`);
  console.log(`   题库: ${DB_FILE}`);
});

