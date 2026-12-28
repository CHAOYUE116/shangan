import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {CATALOG_SCHEMA} from '../../public/lib/catalog.js';
import fs from 'node:fs';
import {sha256,atomicCopy,checkSnapshot} from './asset-files.mjs';
import {validatePolitics} from '../../public/lib/politics.js';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const databases=['tiku_app.db','images.db'];
const pages=['index.html','app.js','lab.js','style.css','sw-local.js','qc-counts.json','image-index.json'];
const entry=['local-bootstrap.js','local-api.js','local-handler.js','ai-local.js','ai-agents.default.json','backup.js','idb-store.js','sqljs-engine.js','crop-math.js'];
const vendors=['pdfjs/pdf.min.mjs','pdfjs/pdf.worker.min.mjs','pdfjs/pdf.worker.mjs','sqljs/sql-wasm.js','sqljs/sql-wasm.wasm','xlsx/xlsx.full.min.js'];
const skills=['skill-gongkao-huasheng13.json','skill-shenlun-master.json'];
const noWebFiles=/\.(?:db(?:-shm|-wal|-journal)?|db\.gz|log|tmp)$/i;
const file=(root,...parts)=>path.resolve(root,...parts);
function ordinary(parent,dest) {
  const rel=path.relative(parent,dest);
  if(!rel||path.isAbsolute(rel)||rel.startsWith('..'+path.sep)||rel==='..')throw Error('路径超出同步目录 '+dest);
  let part=parent;
  for(const name of rel.split(path.sep)){
    part=path.join(part,name);
    if(fs.existsSync(part)&&fs.lstatSync(part).isSymbolicLink())throw Error('不允许跨越链接 '+part);
  }
}
export function assetPlan(root,{withAssets=true,webOnly=false,politicsOnly=false}={}){
  const parent=path.dirname(path.resolve(root));
  const web=file(parent,'webapp'),shell=file(parent,'app-shangan');
  const native=file(shell,'android/app/src/main/assets');
  const targets=webOnly?[web]:[web,path.join(native,'public')];
  const jobs=[];
  const add=(src,dst,expected=null)=>{
    ordinary(parent,src);
    ordinary(parent,dst);
    jobs.push({src,dst,expected});
  };
  const both=(source,name,expected)=>targets.forEach(dir=>add(file(root,source),path.join(dir,name),expected));
  if(!webOnly && !fs.existsSync(file(shell,'android/app/build.gradle')))throw Error('找不到 Android 工程，单独生成网页请用 --web-only');
  const news='release/politics.json';
  validatePolitics(read(file(root,news)),{strict:true});
  both(news,'app-assets/politics.json');
  // 兼容本地预览与旧打包工具。所有消费方都从 release 生成，禁止从旧镜像反向写回。
  add(file(root,news),file(root,'public/app-assets/politics.json'));
  if(withAssets || politicsOnly)add(file(root,news),file(root,'app-assets/politics.json'));
  if(politicsOnly)return jobs;

  for(const name of pages)both('public/next/'+name,name);
  for(const name of entry)both('public/'+name,name);
  for(const name of vendors)both('public/vendor/'+name,'vendor/'+name);
  // 每个新的共享模块自动进入两个 Web 目录。只选择自有 JS，不复制缓存和调试文件。
  for(const name of fs.readdirSync(file(root,'public/lib')).filter(n=>/^[a-z0-9-]+\.js$/.test(n)).sort()){
    both('public/lib/'+name,'lib/'+name);
  }
  const index=read(file(root,'public/next/image-index.json'));
  const names=new Set(Object.values(index.files));
  for(const name of names){
    if(!/^[a-f0-9]{64}\.(png|jpg|gif|webp)$/.test(name))throw Error('非法图片名');
    if(withAssets)both('public/next/app-assets/figures/'+name,'app-assets/figures/'+name,name.slice(0,64));
  }
  if(withAssets)for(const name of skills)both('public/app-assets/'+name,'app-assets/'+name);
  if(!webOnly){
    const config=file(shell,'capacitor.config.json');
    const cfg=read(config);
    if(cfg.webDir!=='../webapp'||cfg.android?.allowMixedContent!==false||cfg.server?.androidScheme!=='https'||cfg.server.url||
      cfg.plugins?.CapacitorHttp?.enabled!==false)throw Error('请核对 Capacitor 本地资源或网络设置');
    add(config,path.join(native,'capacitor.config.json'));
  }
  if(withAssets){
    const report=read(file(root,'app-assets/report.json'));
    const [version,q,c]=fs.readFileSync(file(root,'app-assets/db-version.txt'),'utf8').trim().split(/\s+/);
    const qc=read(file(root,'public/next/qc-counts.json'));
    if(qc.schema!==CATALOG_SCHEMA||!qc.catalog?.scopes||!qc.catalog?.units||report.schema!==2||report.version!==version||index.version!==version||qc.version!==version||
        report.rows.questions!==Number(q)||report.rows.question_categories!==Number(c)){
      throw Error('题库版本、行数、目录或图片索引不一致，请核对 db-version.txt、report-assets、qc-counts、image-index');
    }
    both('app-assets/report.json','app-assets/report.json');
    both('app-assets/db-version.txt','app-assets/db-version.txt');
    if(!webOnly){
      for(const db of databases){
        const source=file(root,'app-assets',db);
        checkSnapshot(source);
        const expected=report.files[db];
        if(!/^[a-f0-9]{64}$/.test(expected?.sha256)||expected.bytes!==fs.statSync(source).size)throw Error('题库文件大小与报告不一致 '+db);
        add(source,path.join(native,db),expected.sha256);
      }
      add(file(root,'app-assets/db-version.txt'),path.join(native,'db-version.txt'));
    }
  }
  for(const target of targets){
    for(const name of ['','app-assets']){
      const dir=path.join(target,name);
      if(!fs.existsSync(dir))continue;
      const files=fs.readdirSync(dir).filter(n=>noWebFiles.test(n));
      if(files.length)throw Error('Web 目录存在不应打包的文件，请核对并移至独立目录 '+dir+' '+files.join(' '));
    }
  }
  return jobs;
}

export function syncAssets(jobs,{check=false}={}){
  const order=[],cache=new Map(),destinations=new Set();
  for(const {src,dst,expected} of jobs){
    if(destinations.has(dst))throw Error('清单目标重复 '+dst);
    destinations.add(dst);
    if(!fs.existsSync(src)||!fs.statSync(src).isFile())throw Error('缺少同步源 '+src);
    if(!cache.has(src))cache.set(src,sha256(src));
    const hash=cache.get(src);
    if(expected && expected!==hash)throw Error('源文件摘要与索引不符 '+src);
    const db=databases.includes(path.basename(dst));
    if(db)checkSnapshot(dst);
    const exists=fs.existsSync(dst);
    if(exists && hash===sha256(dst))continue;
    // Capacitor CLI 重新序列化配置（制表符和换行可能改变）；配置内容仍须完整一致。
    if(exists && path.basename(src)==='capacitor.config.json' && path.basename(dst)==='capacitor.config.json') {
      try { if(isDeepStrictEqual(read(src),read(dst)))continue; } catch { /* 损坏的目标仍按差异处理 */ }
    }
    if(db && (fs.existsSync(dst+'-shm')||fs.existsSync(dst+'-wal')))throw Error('请先关闭数据库并核对伴随文件，禁止覆盖在用库 '+dst);
    order.push({src,dst,hash});
  }
  if(check && order.length)throw Error('有 '+order.length+' 项不一致或缺失\n'+order.slice(0,12).map(o=>o.dst).join('\n'));
  for(const row of order)atomicCopy(row.src,row.dst,row.hash);
  return {total:jobs.length,sources:cache.size,changes:order.length};
}
