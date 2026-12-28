// 枚举最终题面和材料中的图片。默认只读预检，--download 显式补下载，--apply 写独立静态资源。
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {pictureReference} from '../public/lib/image-assets.js';
import {digest,downloadMissing,raster} from './lib/fetch-figure.mjs';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const option=(name,def)=>process.argv.find(s=>s.startsWith('--'+name+'='))?.slice(name.length+3)||def;
const cache=path.resolve(root,option('cache','app-assets/figure-cache'));
const historic=path.resolve(root,option('legacy','public/tarzan-img'));
const dest=path.resolve(root,'public/next/app-assets/figures');
const manifest=path.resolve(root,'public/next/image-index.json');
const previous=fs.existsSync(manifest)?JSON.parse(fs.readFileSync(manifest)):{};
const apply=process.argv.includes('--apply');
const db=new DatabaseSync(path.join(root,'app-assets/tiku_app.db'),{readOnly:true});
const images=new DatabaseSync(path.join(root,'app-assets/images.db'),{readOnly:true});
const bad=option('invalid','')?new Set(JSON.parse(fs.readFileSync(option('invalid'))).errors):new Set();
const version=fs.readFileSync(path.join(root,'app-assets/db-version.txt'),'utf8').trim().split(/\s+/)[0];
const keys=new Set(images.prepare('SELECT key FROM images WHERE length(blob)>0').all().map(row=>row.key).filter(key=>!bad.has(key)));
const ids=new Set(),refs=new Map(),unhandled=new Map(),symbols={};
const fallback=new Map(),subjects=new Map(db.prepare('SELECT id,subjectName FROM papers').all().map(p=>[p.id,p.subjectName]));
let seen=0,shared=0;
const materials=new Map();
for(const r of db.prepare("SELECT subject,material_id,content FROM q_materials WHERE content LIKE '%<img%'").iterate())materials.set(r.subject+'|'+r.material_id,r.content);
for(const r of db.prepare('SELECT subject,material_id,question_id FROM q_material_map WHERE material_id IS NOT NULL').iterate()){
  const html=materials.get(r.subject+'|'+r.material_id);
  if(html)fallback.set(r.subject+'|'+r.question_id,html);
}
const arr=text=>{try{const items=JSON.parse(text);if(Array.isArray(items))return items;}catch{}return [];};
function inspect(qid,html,field){
  if(!html || typeof html!=='string' || !/<img/i.test(html))return;
  for(const m of html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^"'\s>]+))/gi)) {
    const src=m[1]||m[2]||m[3]||'';
    seen++;
    if(/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(src))continue;
    // 旧版 MathType 正好一枚 Symbol 字模（0xBB = U+2248）。只替换完全相同的原始文件。
    // https://www.unicode.org/Public/MAPPINGS/VENDORS/ADOBE/symbol.txt
    if(src.startsWith('data:application/octet-stream;base64,') && src.length<1024 &&
        digest(Buffer.from(src.split(',')[1],'base64'))==='f0d33ecb2b970c9af0599732481db46aeeb7948d1b3bf84bfd506a2772472d2c') {
      symbols[src]='≈';continue;
    }
    const ref=pictureReference(src);
    if(!ref) {
      const k=src.match(/[?&]latex=([^&"']+)/)?.[1];
      if(k && keys.has(k)) {ids.add(k);continue;}
      const name='unsupported:'+digest(src);
      if(!unhandled.has(name))unhandled.set(name,{required:new Set(),analysis:new Set()});
      unhandled.get(name)[field==='analysis'?'analysis':'required'].add(qid);
      continue;
    }
    if(ref.kind==='formula' && keys.has(ref.id)){ids.add(ref.id);continue;}
    if(!refs.has(ref.name))refs.set(ref.name,{...ref,required:new Set(),analysis:new Set(),urls:new Set()});
    const row=refs.get(ref.name);
    row[field==='analysis'?'analysis':'required'].add(qid);
    row.urls.add(ref.href);
  }
}
for(const r of db.prepare('SELECT questionId,paperId,contentHtml,content,options,optionsHtml,analysisHtml,analysis,material FROM questions WHERE coalesce(q_bad,0)=0 ORDER BY id').iterate()){
  inspect(r.questionId,r.contentHtml||r.content,'stem');
  inspect(r.questionId,r.analysisHtml||r.analysis,'analysis');
  const rich=arr(r.optionsHtml),plain=arr(r.options);
  for(let i=0;i<Math.max(rich.length,plain.length);i++)inspect(r.questionId,rich[i]||plain[i],'option');
  const extra=!r.material && fallback.get(subjects.get(r.paperId)+'|'+r.questionId);
  if(extra)shared++;
  inspect(r.questionId,r.material||extra,'material');
}
images.close();db.close();
function alias(ref){
  if(ref.kind!=='image')return null;
  for(const href of ref.urls) {
    const url=new URL(href);
    for(const host of ['fb.fenbike.cn','fb.fbstatic.cn'])for(const query of [url.search,url.search.replaceAll('&','&amp;'),'']) {
      // 沿用 tools/rewrite-tarzan.mjs 的既有资源名。
      const key=createHash('sha1').update('https://'+host+url.pathname+query).digest('hex').slice(0,24);
      if(keys.has(key))return key;
    }
  }
}
function source(row){
  const cached=path.join(cache,digest(row.name)+'.img');
  const prev=previous.files?.[row.name];
  const paths=[cached];
  if(row.kind==='image')paths.push(path.join(historic,row.id));
  if(/^[a-f0-9]{64}\.(?:png|gif|webp|jpg)$/.test(prev||''))paths.push(path.join(dest,prev));
  for(const p of paths) {
    if(!fs.existsSync(p))continue;
    const bytes=fs.readFileSync(p);
    if(!raster(bytes))continue;
    if(p===paths[paths.length-1] && p.startsWith(dest+path.sep) && digest(bytes)!==prev.split('.')[0])continue;
    return bytes;
  }
}
const rows=[...refs.values()].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
for(const row of rows)row.key=alias(row);
if(process.argv.includes('--download')) {
  const missing=rows.filter(row=>!row.key && !source(row));
  await downloadMissing(missing.map(row=>row.href),cache);
}
const result={schema:1,version,symbols,files:{},alias:{},blocked:[],analysis:[]};
const unavailable=[...unhandled.values()];
const unique=new Map();
for(const row of rows){
  if(row.key){result.alias[row.name]=row.key;continue;}
  const bytes=source(row);
  if(!bytes){unavailable.push(row);continue;}
  const tag=digest(bytes)+'.'+raster(bytes);
  result.files[row.name]=tag;
  unique.set(tag,bytes.length);
  if(apply) {
    fs.mkdirSync(dest,{recursive:true});
    const p=path.join(dest,tag);
    if(!fs.existsSync(p))fs.writeFileSync(p,bytes,{flag:'wx'});
    else if(!fs.readFileSync(p).equals(bytes))throw Error('已存在图片内容不符');
  }
}
for(const field of ['required','analysis']){
  result[field==='required'?'blocked':'analysis']=[...new Set(unavailable.flatMap(r=>[...r[field]]))].sort((a,b)=>a-b);
}
const totals={seen,shared,formulaKeys:ids.size,total:rows.length,cachedAliases:Object.keys(result.alias).length,
  otherFiles:Object.keys(result.files).length,uniqueFiles:unique.size,bytes:[...unique.values()].reduce((a,b)=>a+b,0),
  unknown:unhandled.size,missingKeys:unavailable.length,requiredQids:result.blocked.length,analysisQids:result.analysis.length};
console.log(totals);
if(option('report'))fs.writeFileSync(option('report'),JSON.stringify({totals,gaps:unavailable.map(r=>({key:r.name,required:[...r.required],analysis:[...r.analysis]}))}));
const raw=JSON.stringify(result);
if(apply) {
  if(!Object.keys(result.files).length && rows.length)throw Error('没有补充资源，请先准备缓存');
  if((result.blocked.length||result.analysis.length) && !process.argv.includes('--allow-gaps')) throw Error('存在未解决的图片，未覆盖清单');
  fs.writeFileSync(manifest,raw);
}
if(process.argv.includes('--check') && (unavailable.length || !fs.existsSync(manifest) || fs.readFileSync(manifest,'utf8')!==raw)) {
  console.error('图像清单未就绪或与本机题库版本不符');
  process.exitCode=1;
}
