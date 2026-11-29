#!/usr/bin/env node
/**
 * 华图真题卷导入：把 huatu.db 里「按卷名可拼成套」的职测卷，拼成 App 里的真题卷。
 *
 * 卷名来自每题 raw.from（形如「2021年5月全国事业单位联考《职业能力倾向测验》（D类）考生回忆版第37题」），
 * 去掉「第N题」得到卷名；只取卷名含「职业能力倾向测验 / 职测」且客观题 ≥20 道的卷。
 *
 * 用法：
 *   node tools/import-huatu-papers.mjs --dry
 *   node tools/import-huatu-papers.mjs --apply --min 20 --limit 40
 */
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import path from "node:path";

const arg = (k, d = "") => {
  const i = process.argv.indexOf("--" + k);
  return i >= 0 ? (process.argv[i + 1] ?? "true") : d;
};
const has = (k) => process.argv.includes("--" + k);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.resolve(arg("src", path.join(ROOT, "app-assets/huatu.db")));
const DB = path.resolve(arg("db", path.join(ROOT, "app-assets/tiku_app.db")));
const MIN = Number(arg("min", "20"));
const LIMIT = Number(arg("limit", "40"));
const APPLY = has("apply");
const PER_IMG = 40; // 每卷最多内联张数，防止单卷过大

const strip = (h) => String(h || "")
  .replace(/<br\s*\/?>/gi, " ")
  .replace(/<\/(p|div|li)>/gi, " ")
  .replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ")
  .trim();
const imgSrcs = (h) => [...String(h || "").matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]);

const imgCache = new Map();
async function inlineImages(html, budget) {
  if (!html || !/<img/i.test(html)) return html;
  let out = html;
  for (const src of imgSrcs(html)) {
    if (!/^https?:/i.test(src)) continue;
    if (budget.n <= 0) break;
    let data = imgCache.get(src);
    if (data === undefined) {
      try {
        const r = await fetch(src, { signal: AbortSignal.timeout(12000) });
        if (!r.ok) { imgCache.set(src, null); continue; }
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 500 * 1024) { imgCache.set(src, null); continue; }
        const mime = (r.headers.get("content-type") || "image/png").split(";")[0];
        data = `data:${mime};base64,${buf.toString("base64")}`;
        imgCache.set(src, data);
      } catch { imgCache.set(src, null); continue; }
    }
    if (data) { out = out.split(src).join(data); budget.n -= 1; }
  }
  return out;
}

const cleanName = (from) => (String(from || "").split("、")[0] || "").replace(/第[0-9０-９]+题.*$/, "").trim();
const yearOf = (name) => {
  const m = String(name).match(/(20\d{2})/);
  return m ? m[1] : "2026";
};

function answerOf(row) {
  const t = String(row.teach_type || "");
  const raw = row.answer == null ? "" : String(row.answer).trim();
  let nOpt = 0;
  try { nOpt = JSON.parse(row.choices || "[]").length; } catch { nOpt = 0; }
  if (!nOpt) return null;
  if (t === "多选题" || /,/.test(raw)) {
    const idx = raw.split(/[,，\s]+/).map((x) => Number(x) - 1).filter((x) => Number.isInteger(x) && x >= 0 && x < nOpt);
    if (idx.length < 2) return null;
    return { type: 2, answer: [...new Set(idx)].sort((a, b) => a - b).join(","), answerIndex: -1 };
  }
  if (t === "判断题") {
    const v = Number(raw);
    if (!(v === 0 || v === 1)) return null;
    return { type: 5, answer: v ? "A" : "B", answerIndex: v };
  }
  const v = Number(raw);
  if (!Number.isInteger(v) || v < 1 || v > nOpt) return null;
  return { type: 1, answer: String.fromCharCode(64 + v), answerIndex: v - 1 };
}

const src = new DatabaseSync(SRC, { readOnly: true });
const parentMat = new Map();
for (const p of src.prepare("SELECT id, material FROM huatu_questions WHERE teach_type='资料' AND COALESCE(material,'')<>''").all()) {
  parentMat.set(Number(p.id), p.material);
}

// 1) 按卷名分组（用 json_extract 取卷名，避免把 85 万行 raw 全读进内存）
const volCount = new Map();
for (const r of src.prepare(`SELECT id, teach_type, json_extract(raw,'$.from') AS f, json_extract(raw,'$.parent') AS p
  FROM huatu_questions WHERE teach_type IN ('单选题','多选题','判断题')`).iterate()) {
  const name = cleanName(r.f);
  if (!name || !/职业能力倾向测验|职测/.test(name)) continue;
  const v = volCount.get(name) || { name, ids: [] };
  v.ids.push(Number(r.id));
  volCount.set(name, v);
}

const REGION = arg("region", "all");
const rank = (name) => {
  const zj = /浙江/.test(name) ? 0 : 9;
  const qg = /全国|联考|统考/.test(name) ? 1 : 9;
  const v = Math.min(zj, qg);
  return REGION === "zj" ? zj : REGION === "qg" ? qg : v;
};
const pool = [...volCount.values()].filter((v) => v.ids.length >= MIN)
  .map((v) => ({ name: v.name, ids: v.ids, r: rank(v.name) }))
  .sort((a, b) => (a.r - b.r) || (b.ids.length - a.ids.length));
const targets = pool.slice(0, LIMIT);
console.log(`候选卷 ${volCount.size}，≥${MIN} 题的 ${[...volCount.values()].filter((v) => v.ids.length >= MIN).length}，本次处理 ${targets.length} 套`);

const tiku = APPLY ? new DatabaseSync(DB) : null;
const stat = { papers: 0, added: 0, dup: 0, skippedNoMat: 0, skippedAns: 0, imgs: 0 };
let pid = 9400001;

for (const v of targets) {
  const picked = [];
  const full = src.prepare(`SELECT id, stem, choices, answer, analysis, points, raw, teach_type, difficult, material
    FROM huatu_questions WHERE id IN (${v.ids.join(",")}) AND COALESCE(analysis,'')<>''`).all();
  for (const r of full) {
    const ans = answerOf(r);
    if (!ans) { stat.skippedAns += 1; continue; }
    let opts = [];
    try { opts = JSON.parse(r.choices || "[]"); } catch { opts = []; }
    if (!opts.length || opts.some((o) => !strip(o))) { stat.skippedAns += 1; continue; }
    const moduleName = String(r.points || "").split("/")[0];
    let material = "";
    if (moduleName === "资料分析") {
      material = parentMat.get(r.parentId) || "";
      if (strip(material).length < 20) { stat.skippedNoMat += 1; continue; }
    }
    picked.push({ r, ans, opts, material, moduleName });
  }
  if (picked.length < Math.max(10, Math.floor(MIN / 2))) { console.log(`跳过（不足）：${v.name} ${picked.length}`); continue; }
  if (!APPLY) { console.log(`${String(picked.length).padStart(3)} ${v.name.slice(0, 70)}`); continue; }

  const paperId = pid++;
  tiku.prepare(`INSERT OR REPLACE INTO papers (id, subject, subjectName, category, name, questionCount, time)
    VALUES (?, '事业编', '事业编·职测', ?, ?, ?, ?)`)
    .run(paperId, "huatu", v.name, picked.length, yearOf(v.name));

  let n = 0;
  for (const { r, ans, opts, material, moduleName } of picked) {
    const exists = tiku.prepare("SELECT 1 FROM questions WHERE questionId = ? LIMIT 1").get(Number(r.id));
    if (exists) { stat.dup += 1; continue; }
    const budget = { n: PER_IMG };
    let contentHtml = await inlineImages(r.stem, budget);
    let analysisHtml = await inlineImages(r.analysis, budget);
    let matHtml = material ? await inlineImages(material, budget) : null;
    stat.imgs += PER_IMG - budget.n;
    tiku.prepare(`INSERT OR REPLACE INTO questions
      (questionId, paperId, chapter, type, questionType, content, contentHtml, material, options, optionType,
       answer, answerIndex, difficulty, source, analysis, analysisHtml, difficulty_est, difficulty_b, difficulty_src, diff_band, q_bad, q_bad_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'text', ?, ?, ?, 'huatu', ?, ?, ?, ?, 'structural', 'balanced', 0, NULL)`)
      .run(Number(r.id), paperId, moduleName || "其他", ans.type, String(r.teach_type || ""),
        strip(contentHtml), contentHtml, matHtml, JSON.stringify(opts.map((o) => strip(o))),
        ans.answer, ans.answerIndex, Math.min(9, Math.max(1, Math.round(Number(r.difficult) || 5))),
        strip(analysisHtml), analysisHtml,
        Math.min(9, Math.max(1, Math.round(Number(r.difficult) || 5))), null);
    tiku.prepare(`INSERT OR REPLACE INTO question_categories (question_id, subject, category, sub)
      VALUES (?, '事业编·职测', ?, ?)`).run(Number(r.id), moduleName || "其他", String(r.points || "").split("/")[1] || "其他");
    n += 1;
  }
  stat.papers += 1;
  stat.added += n;
  console.log(`写入 ${String(n).padStart(3)} 道 · ${v.name.slice(0, 66)}`);
}

src.close();
if (tiku) {
  console.log("integrity:", tiku.prepare("PRAGMA integrity_check").get().integrity_check);
  tiku.close();
}
console.log(JSON.stringify(stat));
if (!APPLY) console.log("dry-run：加 --apply 才写库");
