#!/usr/bin/env node
/**
 * 华图「按卷」全量导入：拉官方试卷列表 → 建练习拿题目 id → 批量取题 → 写主库。
 *
 * 用法：
 *   node tools/import-huatu-allpapers.mjs --dry --limit 20
 *   node tools/import-huatu-allpapers.mjs --apply --region zj --limit 25
 *   node tools/import-huatu-allpapers.mjs --apply --region all
 *
 * 规则：
 *   - 只要「事业单位 + 职测」卷：卷名含 职业能力倾向测验|职测，且含 事业单位|招聘|统考|联考
 *   - 黑名单：教师/教育/幼教/特岗/学校/医疗/卫生/护理/医院/临床/药学/D类/E类
 *   - 只导客观题（单选/多选/判断），必须有解析、有 2 个以上选项、答案在范围内
 *   - 资料题的材料取父题（parent）的 material
 *   - 图片下载后内联 data URI（离线可看）
 *   - 卷按「浙江 → 全国联考 → 年份新→旧」顺序
 *   - 已导过的华图卷记在 huatu_paper_map，重复跑自动跳过
 */
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

const arg = (k, d = "") => {
  const i = process.argv.indexOf("--" + k);
  return i >= 0 ? (process.argv[i + 1] ?? "true") : d;
};
const has = (k) => process.argv.includes("--" + k);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DB = path.resolve(arg("db", path.join(ROOT, "app-assets/tiku_app.db")));
const APPLY = has("apply");
const NO_IMG = has("no-img");
const LIMIT = Number(arg("limit", "0"));
const REGION = arg("region", "all");

const TOKEN_CANDIDATES = [
  path.join(ROOT, "research/huatu-token.txt"),
  path.resolve(ROOT, "../research/huatu-token.txt"),
];
const TOKEN_PATH = TOKEN_CANDIDATES.find((p) => fs.existsSync(p));
if (!TOKEN_PATH) throw new Error("找不到 huatu-token.txt，先跑 tools/huatu-token.mjs 或手工写入");
const TOKEN = fs.readFileSync(TOKEN_PATH, "utf8").trim();
const BASE = "https://ns.huatu.com";
const H = { token: TOKEN, terminal: "3", "Content-Type": "application/x-www-form-urlencoded" };

const BLACK = /教师|教育|幼教|特岗|学校|医疗|卫生|护理|医院|临床|药学|E类|D类|医生/;
const KEEP = /职业能力倾向测验|职测/;
const SHIYE = /事业单位|招聘|统考|联考/;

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
async function inlineImages(html) {
  if (NO_IMG || !html || !/https?:/i.test(html)) return html;
  let out = String(html);
  for (const src of imgSrcs(html)) {
    if (!/^https?:/i.test(src)) continue;
    let data = imgCache.get(src);
    if (data === undefined) {
      try {
        const r = await fetch(src, { signal: AbortSignal.timeout(15000) });
        if (!r.ok) { imgCache.set(src, null); continue; }
        const buf = Buffer.from(await r.arrayBuffer());
        const mime = (r.headers.get("content-type") || "image/png").split(";")[0];
        if (buf.length > 700 * 1024) { imgCache.set(src, null); continue; }
        data = `data:${mime};base64,${buf.toString("base64")}`;
        imgCache.set(src, data);
      } catch { imgCache.set(src, null); continue; }
    }
    if (data) out = out.split(src).join(data);
  }
  return out;
}

const LETTERS = "ABCDEFGH";
function answerOf(row, nOpt) {
  const t = String(row.teachType || row.teach_type || "");
  const raw = row.answer == null ? "" : String(row.answer).trim();
  if (!nOpt) return null;
  if (t === "多选题" || /[,，]/.test(raw)) {
    const idx = raw.split(/[,，\s]+/).map((x) => Number(x) - 1).filter((x) => Number.isInteger(x) && x >= 0 && x < nOpt);
    if (idx.length < 2) return null;
    const uniq = [...new Set(idx)].sort((a, b) => a - b);
    return { type: 2, answer: uniq.join(","), answerIndex: -1 };
  }
  if (t === "判断题") {
    const v = Number(raw);
    if (v !== 0 && v !== 1) return null;
    return { type: 5, answer: v ? "A" : "B", answerIndex: v };
  }
  const v = Number(raw);
  if (!Number.isInteger(v) || v < 1 || v > nOpt) return null;
  return { type: 1, answer: LETTERS[v - 1], answerIndex: v - 1 };
}

const MODULE_OF = (row) => {
  const t = String(row.teachType || row.teach_type || "");
  if (t === "资料") return "资料分析";
  const pts = []
    .concat(row.pointList || [], row.displayPointNameList || [])
    .map((p) => (typeof p === "string" ? p : p && p.name))
    .filter(Boolean)
    .join(" ");
  for (const m of ["资料分析", "判断推理", "言语理解与表达", "数量关系", "常识判断", "政治理论"]) {
    if (pts.includes(m)) return m;
  }
  if (/资料/.test(pts)) return "资料分析";
  if (/判断/.test(pts)) return "判断推理";
  if (/言语|阅读|填空/.test(pts)) return "言语理解与表达";
  if (/数量|数学|计算/.test(pts)) return "数量关系";
  return "常识判断";
};

async function retry(fn, tries = 4, label = "") {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      if (i === tries - 1) break;
      const wait = 1500 * (i + 1);
      console.log(`  网络错误(${label}) ${String(e && e.message || e).slice(0, 60)} · ${wait}ms 后重试 ${i + 2}/${tries}`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw last;
}
async function post(url, body) {
  return retry(async () => {
    const r = await fetch(url, { method: "POST", headers: H, body, signal: AbortSignal.timeout(30000) });
    const t = await r.text();
    try { return JSON.parse(t); } catch { return { code: -1, msg: t.slice(0, 120) }; }
  }, 4, "POST " + url.replace(/^https:\/\/[^/]+/, "").slice(0, 40));
}
async function get(url) {
  return retry(async () => {
    const r = await fetch(url, { headers: H, signal: AbortSignal.timeout(30000) });
    const t = await r.text();
    try { return JSON.parse(t); } catch { return { code: -1, msg: t.slice(0, 120) }; }
  }, 4, "GET " + url.replace(/^https:\/\/[^/]+/, "").slice(0, 40));
}

async function fetchQuestions(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const j = await get(`${BASE}/q/v4/questions?ids=${batch.join(",")}&terminal=3&appType=2`);
    const d = j && j.data;
    if (Array.isArray(d)) out.push(...d);
    else if (d) {
      if (Array.isArray(d.singleQuestions)) out.push(...d.singleQuestions);
      if (Array.isArray(d.compositeQuestions)) out.push(...d.compositeQuestions);
      if (Array.isArray(d.list)) out.push(...d.list);
    }
  }
  return out;
}

async function main() {
  const LIST_FILE = path.join(ROOT, "research/huatu-list.json");
  let all = [];
  if (fs.existsSync(LIST_FILE)) {
    all = JSON.parse(fs.readFileSync(LIST_FILE, "utf8").replace(/^\uFEFF/, ""));
    console.log("官方卷总数(本地清单):", all.length);
  } else {
    const list = await post("https://v.huatu.com/tiku/common/getlist", "area=0&papertype=&size=2000");
    all = (list && list.data) || [];
    console.log("官方卷总数(接口):", all.length);
  }

  let cand = all.filter((p) => KEEP.test(p.name) && SHIYE.test(p.name) && !BLACK.test(p.name));
  const isZj = (p) => /浙江/.test(p.name) || String(p.area) === "943";
  const isQg = (p) => /全国|联考|统考/.test(p.name);
  cand.sort((a, b) => {
    const ra = isZj(a) ? 0 : isQg(a) ? 1 : 9;
    const rb = isZj(b) ? 0 : isQg(b) ? 1 : 9;
    if (ra !== rb) return ra - rb;
    return Number(b.year || 0) - Number(a.year || 0);
  });
  if (REGION === "zj") cand = cand.filter(isZj);
  if (REGION === "qg") cand = cand.filter(isQg);
  if (LIMIT > 0) cand = cand.slice(0, LIMIT);
  console.log("候选卷:", cand.length, "(浙江", cand.filter(isZj).length, "/ 全国", cand.filter(isQg).length, "/ 其他", cand.filter((p) => !isZj(p) && !isQg(p)).length, ")");

  const db = new DatabaseSync(DB);
  db.exec("PRAGMA busy_timeout=60000");
  db.exec("CREATE TABLE IF NOT EXISTS huatu_paper_map (huatu_id TEXT PRIMARY KEY, our_id INTEGER, questions INTEGER, at TEXT)");
  const done = new Set(db.prepare("SELECT huatu_id FROM huatu_paper_map").all().map((r) => String(r.huatu_id)));
  const maxId = db.prepare("SELECT MAX(id) m FROM papers").get().m || 9500000;
  let nextId = Math.max(9500001, Number(maxId) + 1);

  let papers = 0, questions = 0, skipped = 0;
  for (const p of cand) {
    if (done.has(String(p.id))) { skipped++; continue; }
    const pr = await post(`${BASE}/p/v1/practices/papers?id=${p.id}&mode=1`, `id=${p.id}&mode=1`);
    const paper = pr && pr.data && pr.data.paper;
    if (!paper || !Array.isArray(paper.questions) || !paper.questions.length) {
      console.log("  跳过（无题）:", p.id, p.name);
      continue;
    }
    const ids = paper.questions.map(Number);
    const parents = [];
    const rows = await fetchQuestions(ids);
    for (const r of rows) if (r && r.parent) parents.push(Number(r.parent));
    const parentRows = parents.length ? await fetchQuestions([...new Set(parents)]) : [];
    const matOf = new Map(parentRows.filter(Boolean).map((r) => [Number(r.id), r.material || r.materials || ""]));

    const keep = [];
    for (const r of rows) {
      if (!r || r.id == null) continue;
      const ch = r.choices || {};
      const keys = Object.keys(ch).sort((a, b) => Number(a) - Number(b));
      const opts = keys.map((k) => strip(ch[k]));
      const ans = answerOf(r, opts.length);
      if (!ans) continue;
      const stem = strip(r.stem || "");
      const ana = strip(r.analysis || "");
      if (!stem || stem.length < 6 || !ana || ana.length < 10) continue;
      const mat = r.material ? String(r.material) : matOf.get(Number(r.parent)) || "";
      keep.push({ r, opts, rawOpts: keys.map((k) => String(ch[k] || "")), ans, stem, ana, mat: mat || "" });
    }
    if (!keep.length) { console.log("  跳过（无可用题）:", p.id, p.name); continue; }
    questions += keep.length;
    papers++;
    console.log(`  ${APPLY ? "导入" : "试算"} ${p.id} ${String(p.name).slice(0, 40)} → ${keep.length} 题`);
    if (!APPLY) continue;

    const pid = nextId++;
    db.exec("BEGIN");
    db.prepare(
      "INSERT OR REPLACE INTO papers (id, subject, subjectName, category, name, questionCount, time) VALUES (?,?,?,?,?,?,?)"
    ).run(pid, "syzc", "事业编·职测", "huatu", String(p.name), keep.length, String(p.year || ""));
    for (const k of keep) {
      const qid = Number(k.r.id);
      const contentHtml = await inlineImages(String(k.r.stem || ""));
      const optionsHtml = [];
      for (const h of k.rawOpts) optionsHtml.push(await inlineImages(h));
      const analysisHtml = await inlineImages(String(k.r.analysis || ""));
      const materialHtml = k.mat ? await inlineImages(k.mat) : "";
      const exists = db.prepare("SELECT id FROM questions WHERE questionId=? LIMIT 1").get(qid);
      if (exists) {
        db.prepare(
          "UPDATE questions SET material=CASE WHEN COALESCE(TRIM(material),'')='' THEN ? ELSE material END, analysis=CASE WHEN COALESCE(TRIM(analysis),'')='' THEN ? ELSE analysis END, analysisHtml=CASE WHEN COALESCE(TRIM(analysisHtml),'')='' THEN ? ELSE analysisHtml END WHERE id=?"
        ).run(strip(materialHtml), k.ana, analysisHtml, exists.id);
      } else {
        const q = db.prepare(
          "INSERT INTO questions (questionId, paperId, chapter, type, questionType, content, contentHtml, material, options, optionType, answer, answerIndex, difficulty, source, analysis, analysisHtml) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
        );
        const optionType = k.ans.type === 2 ? 2 : k.ans.type === 5 ? 3 : 1;
        q.run(qid, pid, MODULE_OF(k.r), k.ans.type, String(k.r.teachType || ""), k.stem, contentHtml, strip(materialHtml), JSON.stringify(k.opts), optionType, k.ans.answer, k.ans.answerIndex, Number(k.r.difficult || 5), "huatu", k.ana, analysisHtml);
        db.prepare(
          "INSERT OR IGNORE INTO question_categories (question_id, subject, category, sub) VALUES (?,?,?,?)"
        ).run(qid, "事业编·职测", MODULE_OF(k.r), "");
      }
    }
    db.prepare("INSERT OR REPLACE INTO huatu_paper_map (huatu_id, our_id, questions, at) VALUES (?,?,?,?)").run(String(p.id), pid, keep.length, new Date().toISOString());
    db.exec("COMMIT");
  }
  console.log(`\n完成：卷 ${papers} / 题 ${questions} / 跳过已导 ${skipped}`);
  db.close();
}

main().catch((e) => { console.error("FAILED", e); process.exit(1); });
