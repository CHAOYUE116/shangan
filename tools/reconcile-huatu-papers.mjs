// 对账：旧华图卷（9300001–9300005 灰度 / 9400001–9400060 首批真题）里的题，
// 有多少已经出现在新导入的卷（papers.id >= 9500000）里。
// 输出：汇总 + report/huatu-reconcile-<day>.csv
// 用法：node tools/reconcile-huatu-papers.mjs
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const db = new DatabaseSync(path.join(ROOT, "app-assets/tiku_app.db"), { readOnly: true });

const NEW_MIN = 9500000;
const papers = db.prepare(
  "SELECT id, name, questionCount FROM papers WHERE category = 'huatu' ORDER BY id"
).all();

const qOf = db.prepare("SELECT questionId FROM questions WHERE paperId = ?");
const inNew = db.prepare(
  "SELECT 1 FROM questions WHERE questionId = ? AND paperId >= ? LIMIT 1"
);

const rows = [];
for (const p of papers) {
  const ids = qOf.all(p.id).map((r) => String(r.questionId));
  if (!ids.length) continue;
  let hit = 0;
  for (const qid of ids) if (inNew.get(qid, NEW_MIN)) hit++;
  const cover = hit / ids.length;
  const kind = p.id >= NEW_MIN ? "新导入" : p.id >= 9400000 ? "首批真题" : "灰度";
  rows.push({
    id: p.id,
    kind,
    name: p.name,
    n: ids.length,
    hit,
    cover: Number(cover.toFixed(3)),
    verdict:
      p.id >= NEW_MIN
        ? "—"
        : cover >= 0.9
          ? "可归档"
          : cover >= 0.5
            ? "部分重复"
            : "独有/保留",
  });
}

const old = rows.filter((r) => r.id < NEW_MIN);
const tally = {};
for (const r of old) tally[r.verdict] = (tally[r.verdict] || 0) + 1;
const sum = (k) => old.filter((r) => r.verdict === k).reduce((s, r) => s + r.n, 0);

console.log(`旧卷 ${old.length} 套 / ${old.reduce((s, r) => s + r.n, 0)} 题`);
for (const k of Object.keys(tally)) console.log(`  ${k}: ${tally[k]} 套 / ${sum(k)} 题`);
console.log(`新导入卷 ${rows.filter((r) => r.id >= NEW_MIN).length} 套`);

const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
const out = path.join(ROOT, "report", `huatu-reconcile-${day}.csv`);
const lines = ["id,kind,questions,covered,coverage,verdict,name"];
for (const r of rows) lines.push(`${r.id},${r.kind},${r.n},${r.hit},${r.cover},${r.verdict},"${r.name.replace(/"/g, '""')}"`);
fs.writeFileSync(out, "\uFEFF" + lines.join("\n"), "utf8");
console.log("CSV:", out);
db.close();
