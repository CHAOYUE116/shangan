import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const DRY = !process.argv.includes("--apply");
const ROOT = "D:/Projects/上岸APP/research/gh-tiku/zzcc/gongkao-tiku-master";
const DB = process.argv.includes("--db") ? process.argv[process.argv.indexOf("--db") + 1] : "app-assets/tiku_app.db";
const db = new DatabaseSync(DB);
db.exec("PRAGMA busy_timeout = 60000");

const MAIN = new Set(["案例分析题", "公文写作题", "材料作文题"]);
const SUBJECT_OF = { 综应题库: "事业编·综应", 申论题库: "公务员·申论" };

function sections(md) {
  const parts = md.split(/^##\s*/m);
  const out = {};
  const head = parts.shift() || "";
  out.__head = head;
  for (const p of parts) {
    const nl = p.indexOf("\n");
    const title = (nl === -1 ? p : p.slice(0, nl)).trim();
    const body = nl === -1 ? "" : p.slice(nl + 1).trim();
    out[title] = body;
  }
  return out;
}
const pick = (sec, key) => {
  for (const [k, v] of Object.entries(sec)) if (k.includes(key)) return v;
  return "";
};
function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
function toHtml(text) {
  return text.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
}

let stats = { files: 0, fresh: 0, backAn: 0, backMat: 0, skip: 0 };
const insQ = db.prepare("INSERT INTO questions (questionId, paperId, chapter, type, questionType, content, contentHtml, material, options, optionType, answer, answerIndex, difficulty, source, analysis, analysisHtml, hasVideo) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
const updAn = db.prepare("UPDATE questions SET analysis = ?, analysisHtml = ? WHERE questionId = ? AND COALESCE(TRIM(analysis),'') = ''");
const updMat = db.prepare("UPDATE questions SET material = ? WHERE questionId = ? AND COALESCE(TRIM(material),'') = ''");
const hasQ = db.prepare("SELECT 1 FROM questions WHERE questionId = ? LIMIT 1");

function paperId(subject, label) {
  const row = db.prepare("SELECT id FROM papers WHERE subjectName = ? AND name = ? LIMIT 1").get(subject, label);
  if (row) return row.id;
  const max = db.prepare("SELECT COALESCE(MAX(id), 0) m FROM papers").get().m;
  const id = Math.max(max + 1, 9100001);
  if (!DRY) db.prepare("INSERT INTO papers (id, subject, subjectName, category, name, questionCount, time) VALUES (?,?,?,?,?,?,?)").run(id, subject, subject, "zzcc", label, 0, "2026");
  return id;
}

db.exec("BEGIN");
try {
  for (const dirName of ["综应题库", "申论题库"]) {
    const subject = SUBJECT_OF[dirName];
    const base = path.join(ROOT, dirName);
    for (const sub of fs.readdirSync(base)) {
      const subDir = path.join(base, sub);
      if (!fs.statSync(subDir).isDirectory()) continue;
      const subName = MAIN.has(sub) ? sub : "其他题型";
      const label = `${dirName === "综应题库" ? "综应" : "申论"}真题（zzcc · ${sub}）`;
      for (const f of fs.readdirSync(subDir)) {
        if (!f.endsWith(".md")) continue;
        stats.files += 1;
        const md = fs.readFileSync(path.join(subDir, f), "utf8");
        const sec = sections(md);
        const idm = md.match(/\*\*编号\*\*[：:]\s*(\d+)/);
        if (!idm) { stats.skip += 1; continue; }
        const qid = Number(idm[1]);
        const stem = (pick(sec, "题目") || "").trim();
        const mat = (pick(sec, "给定材料") || "").trim();
        const ans = (pick(sec, "参考答案") || "").trim();
        const demo = (pick(sec, "答题演示") || "").trim();
        const analysis = [ans, demo].filter(Boolean).join("\n\n");
        if (!stem) { stats.skip += 1; continue; }
        const exists = hasQ.get(qid);
        if (exists) {
          if (analysis) { const r = updAn.run(analysis, toHtml(analysis), qid); if (r.changes > 0) stats.backAn += 1; }
          if (mat) { const r = updMat.run(toHtml(mat), qid); if (r.changes > 0) stats.backMat += 1; }
          continue;
        }
        if (!DRY) {
          const pid = paperId(subject, label);
          insQ.run(qid, pid, subName, 5, "主观题", stem, toHtml(stem), mat, "[]", "text", "", -1, 5, "zzcc", analysis, toHtml(analysis), 0);
          db.prepare("INSERT OR IGNORE INTO question_categories (question_id, subject, category, sub) VALUES (?,?,?,?)").run(qid, subject, subName, subName);
        }
        stats.fresh += 1;
      }
    }
  }
  db.exec(DRY ? "ROLLBACK" : "COMMIT");
} catch (e) {
  db.exec("ROLLBACK");
  throw e;
}
console.log(DRY ? "DRY RUN" : "APPLIED", JSON.stringify(stats));
