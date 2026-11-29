#!/usr/bin/env node
/**
 * 给华图题补「引擎要的难度字段」。
 *
 * 华图只有 difficult（2/4/6/8/10 五档）+ difficultyScore（0–1 连续值，在 raw 里）。
 * 我们的引擎读的是：
 *   difficulty_est / difficulty_b / difficulty_src / diff_band
 * 映射：level = difficult/2（1..5）→ est = 1 + (level-1)*2 → 1/3/5/7/9
 *       difficulty_b = (est - 5) / 1.6
 *       diff_band: est<=3 easy / 4-6 balanced / >=7 hard
 *
 * 用法：node tools/apply-huatu-difficulty.mjs --dry | --apply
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
const HUA = join(ROOT, "app-assets", "huatu.db");

const db = new DatabaseSync(DB);

const rows = db
  .prepare(
    `SELECT q.questionId AS id,
            COALESCE(NULLIF(p.difficult,0), 6) AS d,
            COALESCE(p.dscore, 0) AS ds
     FROM questions q LEFT JOIN huatu_points p ON p.id = q.questionId
     WHERE q.source='huatu'`,
  )
  .all();
console.log("华图题:", rows.length, "APPLY=", APPLY);

const upd = db.prepare("UPDATE questions SET difficulty=?, difficulty_est=?, difficulty_b=?, difficulty_src='huatu', diff_band=? WHERE questionId=?");
const dist = new Map();
let n = 0;
db.exec("BEGIN");
for (const r of rows) {
  let lvl = Math.round(Number(r.d) / 2);
  if (!(lvl >= 1 && lvl <= 5)) lvl = 3;
  let est = 1 + (lvl - 1) * 2; // 1/3/5/7/9
  // difficultyScore（0–1）只在中间档做微调（+1），避免把五档打散
  const ds = Number(r.ds) || 0;
  if (ds > 0 && lvl >= 2 && lvl <= 4) est += ds >= 0.6 ? 1 : 0;
  est = Math.max(1, Math.min(9, est));
  const b = Math.round(((est - 5) / 1.6) * 1000) / 1000;
  const band = est <= 3 ? "easy" : est <= 6 ? "balanced" : "hard";
  dist.set(est, (dist.get(est) || 0) + 1);
  if (APPLY) upd.run(est, est, b, band, r.id);
  n++;
  if (APPLY && n % 8000 === 0) console.log("  写库", n);
}
if (APPLY) db.exec("COMMIT");

console.log("难度分布：", [...dist.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join("  "));
if (APPLY) {
  const chk = Object.values(db.prepare("PRAGMA integrity_check").get())[0];
  console.log("已写", n, "· integrity:", chk);
} else console.log("（dry-run）");
