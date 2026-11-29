// 把华图题里内联的 base64 图片抽到 images.db，并把 src 改写成 App 已经支持的
// 「公式图」URL 形式（...formulas?latex=KEY）——这样渲染层不用改，hydrateImages()
// 会走原生桥把 KEY 换成 data:URL，题库 DB 体积能小一大截。
//
// 用法：node tools/extract-huatu-images.mjs [--apply]
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIKU = path.join(ROOT, "app-assets/tiku_app.db");
const IMGS = path.join(ROOT, "app-assets/images.db");
const APPLY = process.argv.includes("--apply");

const FIELDS = ["contentHtml", "analysisHtml", "material", "optionsHtml"];
const DATA_RE = /src="data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)"/g;

const tiku = new DatabaseSync(TIKU);
tiku.exec("PRAGMA busy_timeout = 60000");
const img = new DatabaseSync(IMGS);
img.exec("PRAGMA busy_timeout = 60000");
const ins = img.prepare("INSERT OR IGNORE INTO images (key, mime, blob) VALUES (?, ?, ?)");

console.log(APPLY ? "== APPLY ==" : "== DRY RUN ==");

const rows = tiku.prepare(
  `SELECT id, contentHtml, analysisHtml, material, optionsHtml FROM questions
   WHERE source = 'huatu' AND (
     contentHtml LIKE '%data:image%' OR analysisHtml LIKE '%data:image%' OR
     material LIKE '%data:image%' OR optionsHtml LIKE '%data:image%')`
).all();

let qChanged = 0, imgAdded = 0, imgSkipped = 0, bytesFreed = 0;
const updates = [];

for (const row of rows) {
  let touched = false;
  const next = {};
  for (const f of FIELDS) {
    const html = row[f];
    if (!html || !html.includes("data:image")) { next[f] = html; continue; }
    next[f] = String(html).replace(DATA_RE, (m, mime, b64) => {
      const clean = b64.replace(/\s+/g, "");
      const key = "h" + createHash("sha1").update(clean).digest("hex").slice(0, 23);
      const buf = Buffer.from(clean, "base64");
      touched = true;
      bytesFreed += clean.length;
      if (APPLY) {
        const r = ins.run(key, mime, buf);
        if (r.changes) imgAdded++; else imgSkipped++;
      } else {
        imgSkipped++;
      }
      return `src="https://fb.fenbike.cn/api/planet/accessories/formulas?latex=${key}"`;
    });
  }
  if (touched) {
    qChanged++;
    updates.push({ id: row.id, ...next });
  }
}

const mb = (n) => (n / 1048576).toFixed(1) + " MB";
console.log(`题目改动 ${qChanged} / ${rows.length}`);
console.log(`图片：新写入 ${imgAdded}，已存在跳过 ${imgSkipped}`);
console.log(`内联 base64 原文约 ${mb(bytesFreed)}`);

if (APPLY) {
  const upd = tiku.prepare("UPDATE questions SET contentHtml=?, analysisHtml=?, material=?, optionsHtml=? WHERE id=?");
  tiku.exec("BEGIN");
  for (const u of updates) upd.run(u.contentHtml, u.analysisHtml, u.material, u.optionsHtml, u.id);
  tiku.exec("COMMIT");
  console.log("写入完成，开始 VACUUM …");
  tiku.exec("VACUUM");
  console.log("VACUUM 完成");
}
console.log("integrity:", tiku.prepare("PRAGMA integrity_check").get().integrity_check);
tiku.close();
img.close();
