#!/usr/bin/env node
/**
 * 给被判 R12（材料提到图表但没图 / 材料只有引导语）的华图资料分析题补父题材料 + 图。
 *
 * 与 fill-huatu-zlmaterial.mjs 的差别：选择条件不是「material 为空」，
 * 而是「q_bad_reason 命中 R12」——这些题大多有引导语文字（几字到一两百字）但没有图片。
 *
 * 用法：node tools/fill-huatu-r12.mjs --dry | --apply [--limit N]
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
     WHERE source='huatu' AND chapter='资料分析' AND q_bad_reason LIKE '%材料提到表格%'`,
  )
  .all()
  .map((r) => Number(r.id));
if (LIMIT) todo = todo.slice(0, LIMIT);
console.log("待补 R12 华图题:", todo.length, "APPLY=", APPLY);

const chunks = (a, n) => {
  const out = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
};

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
        putImg.run(key, r.headers.get("content-type") || "image/png", buf);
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

const upd = db.prepare(
  "UPDATE questions SET material=?, q_bad=0, q_bad_reason=NULL WHERE questionId=?",
);
let done = 0;
let addedImg = 0;
let failImg = 0;
let withImg = 0;
if (APPLY) db.exec("BEGIN");
for (const [child, parent] of parentOf.entries()) {
  const raw = matOf.get(parent);
  if (!raw) continue;
  const { html, added, fail } = await inlineImages(raw);
  addedImg += added;
  failImg += fail;
  if (!/<img/i.test(html)) continue; // 父题材料也没图，保持标坏
  withImg++;
  if (APPLY) upd.run(html, child);
  done++;
  if (done % 50 === 0) console.log("  进度", done, "· 新图", addedImg);
}
if (APPLY) db.exec("COMMIT");

console.log(`完成：写回 ${done} 道（带图）· 新图 ${addedImg} · 失败 ${failImg}`);
if (APPLY) {
  console.log("integrity:", Object.values(db.prepare("PRAGMA integrity_check").get())[0]);
}
