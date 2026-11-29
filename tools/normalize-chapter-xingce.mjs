import { DatabaseSync } from 'node:sqlite';

const APPLY = process.argv.includes('--apply');
const db = new DatabaseSync('app-assets/tiku_app.db');

const SIX = new Set(['政治理论', '常识判断', '言语理解与表达', '数量关系', '判断推理', '资料分析']);
const MAP = new Map(Object.entries({
  '资料分斩': '资料分析',
  '数理能力': '数量关系',
  '数量关系（数学运算）': '数量关系',
  '数量关系（数字推理）': '数量关系',
  '常识应用能力': '常识判断',
  '常识部分': '常识判断',
  '基本常识': '常识判断',
  '常识判断（单选题）': '常识判断',
  '常识判断（多选题）': '常识判断',
  '公基判断题': '常识判断',
  '公基多选题': '常识判断',
  '言语理解与表达能力': '言语理解与表达',
  '言语能力与表达': '言语理解与表达',
  '选词填空': '言语理解与表达',
  '语句表达': '言语理解与表达',
  '段落阅读': '言语理解与表达',
  '实词填空': '言语理解与表达',
  '判断推理能力': '判断推理',
  '逻辑推理': '判断推理',
  '类比推理': '判断推理',
  '逻辑判断': '判断推理',
  '定义判断': '判断推理',
  '图形推理': '判断推理',
  '科学推理': '判断推理',
  '事件排序': '判断推理',
  '演绎推理': '判断推理',
  '推理判断': '判断推理',
}));

const rows = db.prepare(`
  SELECT q.questionId id, q.chapter ch, qc.category cat, p.subjectName sub
  FROM questions q
  JOIN papers p ON p.id = q.paperId
  LEFT JOIN question_categories qc ON qc.question_id = q.questionId
  WHERE p.subjectName IN ('事业编·职测','公务员·行测') AND COALESCE(q.q_bad,0)=0
`).all();

let byMap = 0, byCat = 0, fixNull = 0, changed = 0;
const upd = db.prepare('UPDATE questions SET chapter = ? WHERE questionId = ?');
const stat = new Map();

db.exec('BEGIN');
for (const r of rows) {
  const cur = String(r.ch || '');
  if (SIX.has(cur)) continue;
  let next = MAP.get(cur) || '';
  let how = 'map';
  if (!next && r.cat && SIX.has(String(r.cat))) { next = String(r.cat); how = 'cat'; }
  if (!next) continue;
  changed++;
  if (how === 'map') byMap++; else byCat++;
  if (!cur) fixNull++;
  stat.set(cur + ' → ' + next, (stat.get(cur + ' → ' + next) || 0) + 1);
  if (APPLY) upd.run(next, r.id);
}
db.exec(APPLY ? 'COMMIT' : 'ROLLBACK');

console.log(APPLY ? 'APPLIED' : 'DRY-RUN', '| 需修正', changed, '| 按映射表', byMap, '| 按 category 兜底', byCat, '| 原为空', fixNull);
for (const [k, v] of [...stat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log('  ', k, v);
