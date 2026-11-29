#!/usr/bin/env node
/**
 * 补华图资料分析题的父题材料。
 *
 * 背景：华图「材料题」= 复合题（composite），材料挂在父题上；
 * 子题（我们入库的题）里 material 为空，只有 parent 字段指向父题 id。
 * 于是资料分析的材料形态判定（文字/统计表/统计图/综合）全部落到「文字资料」。
 *
 * 做法：子题 → parent → 拉父题 → 取 material / materials[0] 的 HTML
 *       → 图片下载进 images.db（key = h + sha1前23，与现有管道一致）
 *       → src 改写成 formulas?latex=<key>（App 里 hydrateImages 会换回 data:URL）
 *       → 写回 questions.material
 *
 * 用法：node tools/fill-huatu-zlmaterial.mjs --dry | --apply [--limit N] [--conc 4]
 */
import fs from "node:fs";
import crypto from "node:crypto";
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
const CONC = Math.max(1, Number(arg("conc", 4)) || 4);
const DB = String(arg("db", join(ROOT, "app-assets", "tiku_app.db")));
const IMGDB = join(ROOT, "app-assets", "images.db");
const TOKEN = fs.readFileSync(join(ROOT, "..", "research", "huatu-token.txt"), "utf8").trim();

const H = { token: TOKEN, terminal: "3", "Content-Type": "application/json" };
const getJSON = async (url, tries = 4) => {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: H, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } catch (e) {
      if (i === tries - 1) throw e;
      await new Promise((s) => setTimeout(s, 1200 * (i + 1)));
    }
  }
};

const db = new DatabaseSync(DB);
const img = new DatabaseSync(IMGDB);
const hasImg = img.prepare("SELECT 1 FROM images WHERE key=? LIMIT 1");
const putImg = img.prepare("INSERT OR REPLACE INTO images(key,mime,blob) VALUES (?,?,?)");

let todo = db
  .prepare(
    `SELECT questionId AS id FROM questions
     WHERE source='huatu' AND chapter='资料分析' AND COALESCE(TRIM(material),'')=''`,
  )
  .all()
  .map((r) => Number(r.id));
if (LIMIT) todo = todo.slice(0, LIMIT);
console.log("待补材料:", todo.length, "APPLY=", APPLY, "CONC=", CONC);

const chunks = (a, n) => {
  const out = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
};

// 1) 子题 → parent
const parentOf = new Map();
for (const ch of chunks(todo, 100)) {
  const j = await getJSON(
    `https://ns.huatu.com/q/v4/questions?ids=${ch.join(",")}&terminal=3&appType=2`,
  );
  for (const q of j?.data?.singleQuestions || []) {
    if (q.parent) parentOf.set(Number(q.id), Number(q.parent));
  }
}
console.log("拿到 parent 的子题:", parentOf.size);

// 2) 拉父题材料
const parents = [...new Set(parentOf.values())];
const matOf = new Map();
for (const ch of chunks(parents, 100)) {
  const j = await getJSON(
    `https://ns.huatu.com/q/v4/questions?ids=${ch.join(",")}&terminal=3&appType=2`,
  );
  for (const q of j?.data?.compositeQuestions || []) {
    const html = String(q.material || "") || String((q.materials || [])[0] || "");
    if (html) matOf.set(Number(q.id), html);
  }
}
console.log("拿到材料的父题:", matOf.size);

// 3) 下载图片 + 改写 src
const IMG_RE = /<img[^>]+src\s*=\s*["']([^"']+)["']/gi;
const inlineImages = async (html) => {
  const urls = [...html.matchAll(IMG_RE)].map((m) => m[1]).filter((u) => /^https?:/i.test(u));
  if (!urls.length) return { html, added: 0, fail: 0 };
  let out = html;
  let added = 0;
  let fail = 0;
  for (const url of urls) {
    const key = "h" + crypto.createHash("sha1").update(url).digest("hex").slice(0, 23);
    if (!hasImg.get(key)) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(25000) });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const buf = Buffer.from(await r.arrayBuffer());
        const mime = r.headers.get("content-type") || "image/png";
        putImg.run(key, mime, buf);
        added++;
      } catch {
        fail++;
        continue;
      }
    }
    out = out.split(url).join(`https://fb.fenbike.cn/api/planet/accessories/formulas?latex=${key}`);
  }
  return { html: out, added, fail };
};

const upd = db.prepare("UPDATE questions SET material=? WHERE questionId=?");
let done = 0;
let addedImg = 0;
let failImg = 0;
if (APPLY) db.exec("BEGIN");
const queue = [...parentOf.entries()];
for (const [child, parent] of queue) {
  const raw = matOf.get(parent);
  if (!raw) continue;
  const { html, added, fail } = await inlineImages(raw);
  addedImg += added;
  failImg += fail;
  if (APPLY) upd.run(html, child);
  done++;
  if (done % 100 === 0) console.log("  进度", done, "/", queue.length, "· 新图", addedImg);
}
if (APPLY) db.exec("COMMIT");

console.log(`完成：写入材料 ${done} · 新图 ${addedImg} · 失败 ${failImg}`);
if (APPLY) {
  const chk = Object.values(db.prepare("PRAGMA integrity_check").get())[0];
  console.log("integrity:", chk);
}
