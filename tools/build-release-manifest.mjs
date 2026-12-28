#!/usr/bin/env node
// node tools/build-release-manifest.mjs --base https://github.com/CHAOYUE116/shangan/releases/download/tiku-版本 [--apk ...] [--out ...]
// 仅在输出目录打包。清单验证通过后才改名，在另一步显式发布。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createGzip, createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {verifyApk} from './lib/apk-audit.mjs';
import {checkSnapshot,sha256 as hashFile} from './lib/asset-files.mjs';
import {commitArchives} from './lib/release-files.mjs';
import {parseArgs} from 'node:util';
import {dbVersion as validateVersion} from './lib/db-version.mjs';
import { validateManifest } from './lib/release-manifest.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const option={type:'string'};
const {values:args}=parseArgs({options:{base:option,out:option,apk:option,note:option,assets:option}});
const arg=(name,fallback='')=>args[name]??fallback;
const base = arg('base').replace(/\/$/,'');
if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[\w.-]+$/.test(base)) throw Error('需要 --base 和对应的 GitHub Release HTTPS 地址');
const out = path.resolve(root,arg('out','../dist/release'));
const assets = path.resolve(root,arg('assets','app-assets'));
if(out===assets || out===path.resolve(root,'release') || out===root)throw Error('请使用独立的发布目录');
if(!fs.lstatSync(assets).isDirectory())throw Error('资产目录不能是链接');
const originalManifest=path.join(root,'release/manifest.json');
const [dbVersion,rows,categories] = fs.readFileSync(path.join(assets,'db-version.txt'),'utf8').trim().split(/\s+/);
const dbFile = path.join(assets,'tiku_app.db');
const apk=arg('apk');
const current=originalManifest;
const existing=fs.existsSync(current) ? validateManifest(JSON.parse(fs.readFileSync(current,'utf8'))) : null;
validateVersion(dbVersion,existing?.tiku.dbVersion);
let app=existing?.app || null;
if (apk) {
  const {version,versionCode,size,sha256}=verifyApk(root,apk);
  if(app && (versionCode<app.versionCode || versionCode===app.versionCode && sha256!==app.sha256))
    throw Error('安装包版本必须递增');
  app={version,versionCode,code:versionCode,...address(path.basename(apk)),size,sha256};
}
checkSnapshot(dbFile);
checkSnapshot(path.join(assets,'images.db'));
const db = new DatabaseSync(dbFile,{readOnly:true});
let counts;
try {
  counts = db.prepare('SELECT COUNT(DISTINCT questionId) questions,COUNT(*) AS rows,(SELECT COUNT(*) FROM question_categories) categories FROM questions').get();
  const cols=new Set(db.prepare("PRAGMA table_info('questions')").all().map(r=>r.name));
  for(const col of ['id','questionId','paperId','q_bad','difficulty_est','optionsHtml'])if(!cols.has(col))throw Error('缺少必要题库字段 '+col);
  for(const table of ['question_keypoints_ext','q_material_map','materials','q_materials']){
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))throw Error('缺少必要数据表 '+table);
  }
  if (+rows !== counts.rows || +categories !== counts.categories) throw Error('db-version.txt 与题库行数不符');
  if (db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok') throw Error('题库自检失败');
} finally { db.close(); }

if(!fs.existsSync(path.join(assets,'images.db')))throw Error('不能发布缺少图片库的题库');
fs.mkdirSync(out,{recursive:true});
if(!fs.lstatSync(out).isDirectory())throw Error('产物目录不能是链接');
const entries=[],temps=[];
const sha = () => crypto.createHash('sha256');
function address(name) {
  const url = base + '/' + name;
  return {name,url,sources:[{name:'github',url},{name:'gh-proxy',url:'https://gh-proxy.com/'+url}]};
}
async function packed(name, level) {
  const raw = path.join(assets,name);
  const file = path.join(out,name+'.gz');
  const tmp = file+'.'+crypto.randomUUID()+'.tmp';
  temps.push(tmp);
  const h = sha();
  const input=fs.createReadStream(raw);
  input.on('data',chunk=>h.update(chunk));
  await pipeline(input,createGzip({level}),fs.createWriteStream(tmp,{flags:'wx'}));
  const result=await describe(tmp,name+'.gz');
  checkSnapshot(raw);
  if(result.sha256!==h.digest('hex') || result.rawSize!==fs.statSync(raw).size || result.sha256!==hashFile(raw))
    throw Error(name+' 解压回读不一致');
  entries.push({name:name+'.gz',temp:tmp,hash:result.gzSha256});
  return result;
}
async function describe(file,name) {
  const h=sha(), g=sha();
  const input=fs.createReadStream(file);
  input.on('data',chunk=>g.update(chunk));
  let rawSize=0;
  await pipeline(input,createGunzip(),new Writable({write(chunk,_,done){h.update(chunk);rawSize+=chunk.length;done();}}));
  const rawSha256=h.digest('hex');
  const size=fs.statSync(file).size;
  console.log('✓',name,'压缩字节',size,'原始字节',rawSize);
  return {...address(name),gz:true,size,gzSize:size,gzSha256:g.digest('hex'),rawSize,sha256:rawSha256,rawSha256};
}
try{
  const full = await packed('tiku_app.db',9);
  const delta = [];
  for(const f of fs.readdirSync(out).filter(f=>/^delta-.*\.meta\.json$/.test(f)).sort()) {
    const m=JSON.parse(fs.readFileSync(path.join(out,f),'utf8'));
    if (m.to!==dbVersion) continue;
    if (m.targetSha256!==full.sha256) throw Error(f+' 与目标题库不符，请移出旧增量或重新生成');
    const name=f.replace(/\.meta\.json$/,'.json.gz');
    const info=await describe(path.join(out,name),name);
    if(info.size!==m.size || info.rawSize!==m.rawSize || info.gzSha256!==m.sha256 || info.sha256!==m.rawSha256) throw Error(name+' 与增量元数据不符');
    delta.push({from:m.from,to:m.to,...info,counts:m.counts});
  }
  const tiku = {dbVersion,...counts,full,delta};
  const images=await packed('images.db',9);
  if(existing?.tiku?.dbVersion===dbVersion && (existing.tiku.full.sha256!==full.sha256 || existing.images?.sha256!==images.sha256))
    throw Error('题库内容已改变，必须先升级 dbVersion');
  const note=arg('note','题库 '+dbVersion+'，'+tiku.questions+' 题');
  const manifest=validateManifest({schema:1,publishedAt:new Date().toISOString(),app,tiku,images,mirrors:[],note});
  const file=path.join(out,'manifest.json');
  const temp=file+'.'+crypto.randomUUID()+'.tmp';
  temps.push(temp);
  fs.writeFileSync(temp,JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
  entries.push({name:'manifest.json',temp,hash:hashFile(temp)});
  commitArchives(out,entries);
  console.log('✓ 已生成并验证',file);
}finally{
  for(const tmp of temps)if(fs.existsSync(tmp))fs.unlinkSync(tmp);
}
