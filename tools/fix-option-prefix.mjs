#!/usr/bin/env node
/** 安全版：只有「整组 4 个选项都按 A./B./C./D. 顺序开头」才剥掉标号。 */
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const APPLY = process.argv.includes("--apply");
const db = new DatabaseSync(join(ROOT, "app-assets", "tiku_app.db"));

const LETTERS = ["A", "B", "C", "D"];
const rows = db
  .prepare(
    `SELECT questionId, options FROM questions
      WHERE type IN (1,2,3) AND (
        options GLOB '*[ABCD].*' OR options GLOB '*[ABCD]、*' OR options GLOB '*[ABCD]．*'
      )`,
  )
  .all();

const pat = (L) => new RegExp(`^\\s*[${L}${L === "A" ? "Ａ" : L === "B" ? "Ｂ" : L === "C" ? "Ｃ" : "Ｄ"}]\\s*[.、．:：]\\s*`);

let changed = 0;
const log = [];
for (const r of rows) {
  let opts;
  try {
    opts = JSON.parse(String(r.options || "[]"));
  } catch {
    continue;
  }
  if (!Array.isArray(opts) || opts.length !== 4) continue;
  if (!opts.every((o) => typeof o === "string")) continue;
  // 必须四个都按 A/B/C/D 顺序带标号才动
  const ok = opts.every((o, i) => pat(LETTERS[i]).test(o));
  if (!ok) continue;
  const stripped = opts.map((o, i) => o.replace(pat(LETTERS[i]), ""));
  if (stripped.some((o) => !o.trim())) continue;
  changed++;
  if (log.length < 10) log.push({ id: r.questionId, after: stripped.slice(0, 2) });
  if (APPLY) db.prepare("UPDATE questions SET options=? WHERE questionId=?").run(JSON.stringify(stripped), r.questionId);
}
console.log(`${APPLY ? "APPLIED" : "DRY"} 候选 ${rows.length} · 改写 ${changed}`);
for (const l of log) console.log(JSON.stringify(l));
if (APPLY) console.log("integrity:", db.prepare("PRAGMA integrity_check").get().integrity_check);
