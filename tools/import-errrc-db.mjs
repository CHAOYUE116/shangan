import { DatabaseSync } from "node:sqlite";
const DRY = !process.argv.includes("--apply");
const SRC = process.argv.includes("--src") ? process.argv[process.argv.indexOf("--src") + 1] : "D:/Projects/上岸APP/research/gh-tiku/errrc/tiku.db";
const t = new DatabaseSync(SRC, { readOnly: true });
const o = new DatabaseSync("app-assets/tiku_app.db");
o.exec("PRAGMA busy_timeout = 60000");
const have = new Set(o.prepare("SELECT DISTINCT questionId FROM questions").all().map((r) => String(r.questionId)));
const rows = t.prepare(`SELECT q.*, p.subjectName s, p.subject sub, p.category cat, p.name pname, p.time ptime, p.difficulty pdiff FROM questions q LEFT JOIN papers p ON p.id = q.paperId`).all();
const seen = new Set();
let fresh = 0, dup = 0;
const papers = new Map();
for (const r of rows) {
  if (seen.has(String(r.questionId))) { dup += 1; continue; }
  seen.add(String(r.questionId));
  if (have.has(String(r.questionId))) { dup += 1; continue; }
  fresh += 1;
  const key = (r.s || "事业编·职测") + "|" + (r.pname || "errrc 导入");
  papers.set(key, (papers.get(key) || 0) + 1);
}
console.log(DRY ? "DRY" : "APPLY", { rows: rows.length, fresh, dup, papers: papers.size });
console.log([...papers.entries()].slice(0, 8).map(([k, n]) => k + " × " + n).join(" | "));
if (!DRY) {
  const insP = o.prepare("INSERT INTO papers (id, subject, subjectName, category, name, questionCount, time, difficulty) VALUES (?,?,?,?,?,?,?,?)");
  const insQ = o.prepare("INSERT INTO questions (questionId, paperId, chapter, type, questionType, content, contentHtml, material, options, optionType, answer, answerIndex, difficulty, source, analysis, analysisHtml, hasVideo) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const byName = new Map();
  let id = 9200001;
  o.exec("BEGIN");
  try {
    for (const r of rows) {
      if (have.has(String(r.questionId))) continue;
      if ([...seen].indexOf(String(r.questionId)) !== -1 && !have.has(String(r.questionId))) { /* 只处理第一条 */ }
    }
    // 真正插入
    const done = new Set();
    for (const r of rows) {
      const qid = String(r.questionId);
      if (have.has(qid) || done.has(qid)) continue;
      done.add(qid);
      const subject = r.s || "事业编·职测";
      const pname = r.pname || `${subject} · errrc 导入`;
      let pid = byName.get(subject + "|" + pname);
      if (!pid) {
        const ex = o.prepare("SELECT id FROM papers WHERE name = ? AND subjectName = ? LIMIT 1").get(pname, subject);
        if (ex) pid = ex.id;
        else { pid = id++; insP.run(pid, r.sub || subject, subject, r.cat || "errrc", pname, 0, r.ptime || "2026", r.pdiff || 5); }
        byName.set(subject + "|" + pname, pid);
      }
      insQ.run(r.questionId, pid, r.chapter, r.type, r.questionType, r.content, r.contentHtml, r.material, r.options, r.optionType, r.answer, r.answerIndex, r.difficulty, "errrc", r.analysis, r.analysisHtml, r.hasVideo || 0);
      o.prepare("INSERT OR IGNORE INTO question_categories (question_id, subject, category, sub) VALUES (?,?,?,?)").run(r.questionId, subject, r.chapter || "未分类", r.chapter || "未分类");
    }
    o.exec("COMMIT");
  } catch (e) { o.exec("ROLLBACK"); throw e; }
  console.log("inserted papers:", byName.size, "| unique:", o.prepare("SELECT COUNT(DISTINCT questionId) u FROM questions").get().u);
}
