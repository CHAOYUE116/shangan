// 核心 package.json 的 version 与 shangan.versionCode 是正在构建的版本。
// release/manifest.json 只描述已有下载地址的安装包，开发阶段允许落后于当前源码。
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {compareVersion} from './release-manifest.mjs';

const codePattern=/^\s*versionCode[ \t]+(\d+)[ \t]*\r?$/gm;
const namePattern=/^\s*versionName[ \t]+"([^"]+)"[ \t]*\r?$/gm;
const appPattern=/^const APP_VERSION = '([^']+)';[ \t]*\r?$/gm;
const backupPattern=/^export const APP_VERSION = '([^']+)';[ \t]*\r?$/gm;
const versionSyntax=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function capture(text,re,label) {
  const all=[...text.matchAll(re)];
  if(all.length!==1)throw Error('需要唯一的 '+label+' 定义');
  return all[0][1];
}
function validate(version,versionCode) {
  if(typeof version!=='string' || !versionSyntax.test(version) || version.split('.').some(n=>!Number.isSafeInteger(+n)) ||
    !Number.isSafeInteger(versionCode) || versionCode<=0 || versionCode>2147483647) throw Error('版本应为三段数字，versionCode 为正整数');
  return {version,versionCode};
}

export function sourceVersion(root) {
  const pkg=JSON.parse(fs.readFileSync(path.resolve(root,'package.json'),'utf8'));
  return validate(pkg.version,pkg.shangan?.versionCode);
}

export function versionPlan(root,target,{coreOnly=false}={}) {
  const current=sourceVersion(root);
  const next=target ? validate(target.version,target.versionCode) : current;
  if(next.versionCode<current.versionCode || compareVersion(next.version,current.version)<0 ||
     next.version!==current.version && next.versionCode===current.versionCode)throw Error('切换到新版需要更大的 versionCode，不能倒退');
  // 导出文件也记录 App 版本。只提升界面版本会使新备份看起来来自旧包。
  const files=['package.json','package-lock.json','public/next/app.js','public/backup.js'];
  if(!coreOnly)files.push('../app-shangan/package.json','../app-shangan/package-lock.json','../app-shangan/android/app/build.gradle');
  const jobs=files.map(relative=>{
    const file=path.resolve(root,relative);
    if(!fs.lstatSync(file).isFile())throw Error('需要普通文件 '+relative);
    const before=fs.readFileSync(file,'utf8');
    let after;
    if(relative.endsWith('.json')) {
      const value=JSON.parse(before);
      if(relative.endsWith('package-lock.json')) {
        if(!value.packages?.[''])throw Error('锁文件缺少根包 '+relative);
        value.packages[''].version=next.version;
      } else if(relative==='package.json') value.shangan.versionCode=next.versionCode;
      value.version=next.version;
      // 只改版本字段，保留其余字段、缩进和文件换行。
      const original=JSON.parse(before);
      if(original.version===next.version && (!relative.endsWith('package-lock.json') ||
        original.packages[''].version===next.version) && (relative!=='package.json' || original.shangan.versionCode===next.versionCode)) {
        after=before;
      } else {
        const indent=before.match(/\n([ \t]+)"/)?.[1] || '  ';
        after=(JSON.stringify(value,null,indent)+(before.endsWith('\n')?'\n':'')).replaceAll('\n',before.includes('\r\n')?'\r\n':'\n');
      }
    } else if(relative.endsWith('.js')) {
      const pattern=relative==='public/backup.js'?backupPattern:appPattern;
      const old=capture(before,pattern,relative+' APP_VERSION');
      after=before.replace(pattern,line=>line.replace(old,next.version));
    } else {
      const code=capture(before,codePattern,'versionCode');
      const name=capture(before,namePattern,'versionName');
      after=before.replace(codePattern,line=>line.replace(code,String(next.versionCode)))
        .replace(namePattern,line=>line.replace(name,next.version));
    }
    return {relative,file,before,after};
  });
  return {current,next,jobs:jobs.filter(j=>j.before!==j.after)};
}

export function verifyVersions(root,{coreOnly=false,manifest}={}) {
  const {jobs,current}=versionPlan(root,null,{coreOnly});
  if(jobs.length)throw Error('版本元数据不一致 '+jobs.map(j=>j.relative).join('、'));
  if(manifest?.app) {
    const a=manifest.app;
    if(a.versionCode>current.versionCode || (a.versionCode===current.versionCode && a.version!==current.version) ||
        compareVersion(a.version,current.version)>0)throw Error('发布清单的应用版本与源码冲突');
  }
  return current;
}

// 先读取并校验所有文件，再逐个原子替换。写入中断时只还原仍等于本次输出的文件。
export function applyVersions(plan,replace=fs.renameSync) {
  const written=[];
  function swap(job,expected,text) {
    const tmp=job.file+'.'+randomUUID()+'.tmp';
    try {
      fs.writeFileSync(tmp,text,{flag:'wx'});
      if(fs.readFileSync(job.file,'utf8')!==expected)throw Error('检测到并发修改 '+job.relative);
      replace(tmp,job.file);
    }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
  }
  try {
    for(const job of plan.jobs){
      swap(job,job.before,job.after);
      written.push(job);
    }
    for(const job of written) if(fs.readFileSync(job.file,'utf8')!==job.after) throw Error('回读失败 '+job.relative);
  }catch(error){
    const conflicts=[];
    for(const job of written.reverse()) {
      try{swap(job,job.after,job.before);}catch{conflicts.push(job.relative);}
    }
    if(conflicts.length)throw new Error('版本文件有并发修改，请核对 '+conflicts.join('、'),{cause:error});
    throw error;
  }
}
