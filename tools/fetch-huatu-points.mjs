#!/usr/bin/env node
/**
 * 给「按卷导入」的华图题补齐考点路径（pointList）。
 *
 * 背景：huatu.db 里的 points 来自 id 扫描，只覆盖扫到的 id；
 *       按卷导入的 3 万多道题大部分不在扫描结果里 → 二级分类落空。
 * 做法：直接调华图取题接口（100 个一批），把 pointList 落成
 *       tiku_app.db 的新表 huatu_points(id INTEGER PRIMARY KEY, points TEXT)。
 *
 * 用法：
 *   node tools/fetch-huatu-points.mjs --dry
 *   node tools/fetch-huatu-points.mjs --apply [--limit 0] [--conc 4]
 */
import fs from "node:fs";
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
const LIMIT = Number(arg("limit", 0)) || 0;
const CONC = Number(arg("conc", 4)) || 4;
const DB = String(arg("db", join(ROOT, "app-assets", "tiku_app.db")));

const token = fs.readFileSync(join(ROOT, "..", "research", "huatu-token.txt"), "utf8").trim();
const H = {
  token,
  terminal: "3",
  "Content-Type": "application/json",
  Accept: "application/json",
  Origin: "https://v.huatu.com",
  Referer: "https://v.huatu.com/",
};

const db = new DatabaseSync(DB);
db.exec("PRAGMA journal_mode=WAL");
db.exec("CREATE TABLE IF NOT EXISTS huatu_points (id INTEGER PRIMARY KEY, points TEXT, at TEXT)");
for (const c of ["difficult INTEGER", "dscore REAL"]) {
  try { db.exec("ALTER TABLE huatu_points ADD COLUMN " + c); } catch {}
}

const ids = db
  .prepare(
    `SELECT DISTINCT q.questionId AS id FROM questions q
     WHERE q.source='huatu'
       AND NOT EXISTS (SELECT 1 FROM huatu_points p WHERE p.id=q.questionId)`,
  )
  .all()
  .map((r) => Number(r.id));
console.log("待补考点的题:", ids.length, "APPLY=", APPLY);

const pick = (row) => {
  const pl = row.pointList || row.displayPointNameList || [];
  const first = Array.isArray(pl) ? pl[0] : null;
  const names = first && Array.isArray(first.pointsName) ? first.pointsName : [];
  return names.filter(Boolean).join("/");
};

async function fetchBatch(batch, out) {
  const url = `https://ns.huatu.com/q/v4/questions?ids=${batch.join("%2C")}&terminal=3&appType=2`;
  const r = await fetch(url, { headers: H, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  const d = (j && j.data) || {};
  const list = [...(d.singleQuestions || []), ...(d.compositeQuestions || [])];
  for (const row of list) {
    const id = Number(row.id || row.questionId || 0);
    if (!id || !WANT.has(id)) continue;
    out.push([id, pick(row), Number(row.difficult) || 0, Number(row.difficultyScore) || 0]);
  }
}

const ins = db.prepare("INSERT OR REPLACE INTO huatu_points(id, points, difficult, dscore, at) VALUES (?,?,?,?,datetime('now'))");

let done = 0;
let found = 0;
const batches = [];
const work = LIMIT ? ids.slice(0, LIMIT) : ids;
const WANT = new Set(work);
for (let i = 0; i < work.length; i += 100) batches.push(work.slice(i, i + 100));

const runBatch = async (batch) => {
  for (let a = 0; a < 4; a++) {
    const out = [];
    try {
      await fetchBatch(batch, out);
      if (APPLY) {
        db.exec("BEGIN");
        for (const [id, pt, df, ds] of out) if (pt || df) ins.run(id, pt, df, ds);
        db.exec("COMMIT");
      }
      found += out.filter(([, p]) => p).length;
      done += batch.length;
      if (done % 2000 < 100) console.log(`  进度 ${done}/${work.length} · 有考点 ${found}`);
      return;
    } catch (e) {
      if (a === 3) {
        console.log("  批次失败", batch[0], String(e.message || e));
        return;
      }
      await new Promise((r) => setTimeout(r, 1200 * (a + 1)));
    }
  }
};

for (let i = 0; i < batches.length; i += CONC) {
  await Promise.all(batches.slice(i, i + CONC).map(runBatch));
}

console.log(`完成：请求题 ${done} · 有考点 ${found} · 写入表 huatu_points`);
