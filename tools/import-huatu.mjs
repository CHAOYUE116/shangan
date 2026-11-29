#!/usr/bin/env node
/**
 * 华图灰度导入：从 app-assets/huatu.db 挑一小批题，写进主库 app-assets/tiku_app.db。
 *
 * 只做「能显示、能判分」这件事，不追求量：
 *   - 只要客观题（单选/多选/判断），必须有解析、必须有 2 个以上选项、答案在范围内
 *   - 资料分析必须有材料（材料在 material 列，图片形式也算）
 *   - 图片全部下载后内联成 data URI（华图图片是外链 OSS，离线打不开）
 *   - questionId 直接用华图的 id（4 千万级，和粉笔 id 不冲突），source='huatu'
 *   - 每模块建一张虚拟卷 papers.id=9300001..9300005，方便「按试卷练习」看灰度
 *
 * 用法：
 *   node tools/import-huatu.mjs --dry                 # 只统计，不写库
 *   node tools/import-huatu.mjs --apply --per 60      # 每模块 60 道，共 300
 *   node tools/import-huatu.mjs --apply --per 60 --no-img   # 跳过图片下载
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
const PER = Number(arg("per", "60"));
const APPLY = has("apply");
const NO_IMG = has("no-img");

const MODULES = [
  { name: "判断推理", key: "判断推理", paperId: 9300001 },
  { name: "言语理解与表达", key: "言语理解与表达", paperId: 9300002 },
  { name: "数量关系", key: "数量关系", paperId: 9300003 },
  { name: "资料分析", key: "资料分析", paperId: 9300004 },
  { name: "常识判断", key: "常识判断", paperId: 9300005 },
];

const strip = (h) => String(h || "")
  .replace(/<br\s*\/?>/gi, " ")
  .replace(/<\/(p|div|li)>/gi, " ")
  .replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ")
  .trim();

const imgSrcs = (h) => [...String(h || "").matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]);

async function inlineImages(html, cache) {
  if (!html || !/https?:/i.test(html)) return html;
  let out = html;
  for (const src of imgSrcs(html)) {
    if (!/^https?:/i.test(src)) continue;
    let data = cache.get(src);
    if (data === undefined) {
      try {
        const r = await fetch(src, { signal: AbortSignal.timeout(12000) });
        if (!r.ok) { cache.set(src, null); continue; }
        const buf = Buffer.from(await r.arrayBuffer());
        const mime = (r.headers.get("content-type") || "image/png").split(";")[0];
        if (buf.length > 600 * 1024) { cache.set(src, null); continue; }
        data = `data:${mime};base64,${buf.toString("base64")}`;
        cache.set(src, data);
      } catch { cache.set(src, null); continue; }
    }
    if (data) out = out.split(src).join(data);
  }
  return out;
}

const letters = (n, start = 0) => Array.from({ length: n }, (_, i) => String.fromCharCode(65 + start + i));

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
  return { type: 1, answer: letters(v, 0).slice(-1)[0], answerIndex: v - 1 };
}

const src = new DatabaseSync(SRC, { readOnly: true });
// 资料题的材料挂在「父题」上（teach_type='资料'），子题的 raw.parent 指过去 —— 先建一张 id→材料 的表
const parentMat = new Map();
for (const p of src.prepare("SELECT id, material FROM huatu_questions WHERE teach_type='资料' AND COALESCE(material,'')<>''").all()) {
  parentMat.set(Number(p.id), p.material);
}
const parentOf = (raw) => {
  try { return Number(JSON.parse(raw || "{}").parent) || 0; } catch { return 0; }
};
const tiku = APPLY ? new DatabaseSync(DB) : null;

const stat = { picked: 0, skipped: {}, added: 0, withImg: 0, imgFail: 0 };
const bump = (k) => { stat.skipped[k] = (stat.skipped[k] || 0) + 1; };
const imgCache = new Map();

for (const m of MODULES) {
  const where = [
    "points LIKE ?",
    "teach_type IN ('单选题','多选题','判断题')",
    "COALESCE(analysis,'') <> ''",
    "COALESCE(choices,'[]') LIKE '%[%'",
  ];
  if (m.name === "资料分析") where.push("COALESCE(material,'') <> ''");
  if (m.name === "资料分析") where.pop();   // 材料在父题，不能按 material 列过滤
  const rows = src.prepare(
    `SELECT id, stem, choices, answer, analysis, points, source, year, area, teach_type, difficult, material, raw
     FROM huatu_questions WHERE ${where.join(" AND ")}
     ORDER BY (id * 7919) % 100000 LIMIT ?`
  ).all(m.key + "/%", PER * 3);

  const picked = [];
  for (const r of rows) {
    if (picked.length >= PER) break;
    const ans = answerOf(r);
    if (!ans) { bump("答案不合法"); continue; }
    let opts = [];
    try { opts = JSON.parse(r.choices || "[]"); } catch { opts = []; }
    if (!opts.length || opts.some((o) => !strip(o))) { bump("选项为空"); continue; }
    const stem = String(r.stem || "");
    if (strip(stem).length < 8) { bump("题干太短"); continue; }
    if (m.name === "资料分析") {
      const mat = parentMat.get(parentOf(r.raw)) || "";
      if (strip(mat).length < 20) { bump("资料无材料"); continue; }
      r.material = mat;
    }
    picked.push({ r, ans, opts });
  }
  stat.picked += picked.length;

  if (!APPLY) {
    console.log(`${m.name}: 可用 ${picked.length}/${PER}`);
    continue;
  }

  // 虚拟卷
  tiku.prepare(`INSERT OR REPLACE INTO papers (id, subject, subjectName, category, name, questionCount, time)
    VALUES (?, '事业编', '事业编·职测', ?, ?, ?, '2026')`)
    .run(m.paperId, "huatu", `华图灰度 · ${m.name}`, picked.length);

  for (const { r, ans, opts } of picked) {
    let contentHtml = r.stem;
    let analysisHtml = r.analysis;
    let material = m.name === "资料分析" ? r.material : null;
    if (!NO_IMG) {
      const before = `${contentHtml}${analysisHtml}${material || ""}`;
      if (/<img/i.test(before)) {
        stat.withImg += 1;
        contentHtml = await inlineImages(contentHtml, imgCache);
        analysisHtml = await inlineImages(analysisHtml, imgCache);
        if (material) material = await inlineImages(material, imgCache);
        const after = `${contentHtml}${analysisHtml}${material || ""}`;
        if (imgSrcs(after).some((s) => /^https?:/i.test(s))) stat.imgFail += 1;
      }
    }
    const content = strip(contentHtml);
    const analysis = strip(analysisHtml);
    const optionTexts = opts.map((o) => strip(o));
    const sub = String(r.points || "").split("/")[1] || "其他";
    const diff = Math.min(9, Math.max(1, Math.round(Number(r.difficult) || 5)));

    tiku.prepare(`INSERT OR REPLACE INTO questions
      (questionId, paperId, chapter, type, questionType, content, contentHtml, material, options, optionType,
       answer, answerIndex, difficulty, source, analysis, analysisHtml, difficulty_est, difficulty_b, difficulty_src, diff_band, q_bad, q_bad_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'text', ?, ?, ?, 'huatu', ?, ?, ?, ?, 'structural', 'balanced', 0, NULL)`)
      .run(Number(r.id), m.paperId, m.name, ans.type, String(r.teach_type || ""),
        content, contentHtml, material, JSON.stringify(optionTexts),
        ans.answer, ans.answerIndex, diff, analysis, analysisHtml, diff, null);
    tiku.prepare(`INSERT OR REPLACE INTO question_categories (question_id, subject, category, sub)
      VALUES (?, '事业编·职测', ?, ?)`).run(Number(r.id), m.name, sub);
    tiku.prepare(`DELETE FROM question_categories WHERE question_id = ? AND subject <> '事业编·职测'`).run(Number(r.id));
    stat.added += 1;
  }
  console.log(`${m.name}: 写入 ${picked.length} 道（含图 ${stat.withImg}）`);
}

src.close();
if (tiku) {
  tiku.exec("PRAGMA integrity_check");
  tiku.close();
}
console.log(JSON.stringify(stat, null, 1));
if (!APPLY) console.log("dry-run：加 --apply 才写库");
