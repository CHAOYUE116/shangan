#!/usr/bin/env node
/**
 * 资料分析二级统一成「材料形态」四类（文字资料/统计表/统计图/综合资料），
 * 对全库（含粉笔）执行，把原先按考点分的「增长/比重/平均数…」一并归位。
 *
 * 规则（与 tools/remap-huatu-sub.mjs 的 zlfxSub 一致）：
 *  - 无材料：题干有图 → 统计图；否则 文字资料
 *  - 材料 ≥2 张图 → 综合资料
 *  - 材料 1 张图：解析/题干出现「折线/柱状/条形/饼图/趋势图/图中可知/由图」且无「表中/表格/统计表」→ 统计图；否则 统计表
 *  - 材料纯文字 → 文字资料
 *
 * 用法：node tools/reclassify-zlfx-all.mjs --dry | --apply
 */
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const arg = (k, d) => {
  const i = process.argv.indexOf("--" + k);
  if (i < 0) return d;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
};
const APPLY = !!arg("apply", false);
const DB = String(arg("db", join(ROOT, "app-assets", "tiku_app.db")));

const db = new DatabaseSync(DB);
const rows = db
  .prepare(
    `SELECT q.questionId AS id, q.material AS m, q.contentHtml AS ch, q.analysisHtml AS ah,
            q.analysis AS an, qc.sub AS sub
     FROM questions q JOIN question_categories qc ON qc.question_id = q.questionId
     WHERE qc.category='资料分析'`,
  )
  .all();
console.log("资料分析题:", rows.length, "APPLY=", APPLY);

const imgCount = (s) => (String(s || "").match(/<img/gi) || []).length;
const CHART = /折线|柱状|条形|饼图|扇形|趋势图|图中可知|由图|如图|柱形/;
const TABLE = /表中|表格|统计表|如下表|上表|下表/;

const dist = new Map();
let changed = 0;
const upd = db.prepare("UPDATE question_categories SET sub=? WHERE question_id=?");
if (APPLY) db.exec("BEGIN");
for (const r of rows) {
  const mat = String(r.m || "");
  const imgs = imgCount(mat);
  let sub;
  if (!mat.trim()) {
    sub = imgCount(r.ch) ? "统计图" : "文字资料";
  } else if (imgs >= 2) sub = "综合资料";
  else if (imgs === 1) {
    const text = mat + String(r.an || "") + String(r.ah || "");
    sub = CHART.test(text) && !TABLE.test(text) ? "统计图" : "统计表";
  } else sub = "文字资料";
  dist.set(sub, (dist.get(sub) || 0) + 1);
  if (APPLY && sub !== r.sub) {
    upd.run(sub, r.id);
    changed++;
  }
}
if (APPLY) db.exec("COMMIT");
console.log("分布：", [...dist.entries()].map(([k, v]) => `${k}:${v}`).join("  "));
if (APPLY) {
  console.log("改判", changed, "道 · integrity:", Object.values(db.prepare("PRAGMA integrity_check").get())[0]);
} else console.log("（dry-run）");
