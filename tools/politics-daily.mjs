#!/usr/bin/env node
// 在 out/ 生成候选。校验、合并和回读成功才更新唯一发布源。Windows 和 CI 都可以 --no-push 运行。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {savePolitics} from './lib/politics-store.mjs';
import {validatePolitics} from '../public/lib/politics.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const args=process.argv.slice(2);
const opt=(key,def)=>args.includes(key)?args[args.indexOf(key)+1]:def;
const rel='release/politics.json',dest=path.join(root,rel);
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
if(args.includes('--check')){
  const checked=validatePolitics(read(dest),{strict:true});
  console.log('时政校验通过',checked.items.length,'篇',checked.items.reduce((n,x)=>n+(x.practice?.length||0),0),'题');
}else{
  if(args.includes('--input') && !args.includes('--no-push'))throw Error('指定本地候选时需要 --no-push');
  const input=opt('--input',path.join(root,'out','politics.candidate.json'));
  const publish=args.includes('--push')&&!args.includes('--no-push');
  const git=(...params)=>execFileSync('git',params,{cwd:root,encoding:'utf8'}).trim();
  if(publish && (git('branch','--show-current')!=='main'||git('status','--porcelain','--',rel))){
    throw Error('发布前请先检查当前分支和时政文件的本地修改');
  }
  if(!args.includes('--input'))execFileSync(process.execPath,['tools/fetch-politics.mjs','--limit',opt('--limit','12')],{cwd:root,stdio:'inherit'});
  const candidate=read(input);
  const changed=savePolitics(dest,candidate);
  const result=validatePolitics(read(dest),{strict:true});
  console.log(changed?'时政已更新':'内容未变化',result.items.length,'篇',result.items[0].date);
  // 本地兼容副本由资产清单统一生成，CI 单独检出核心仓库也能工作。
  if(fs.existsSync(path.resolve(root,'../app-shangan/android/app'))){
    execFileSync(process.execPath,['tools/sync-webapp.mjs','--politics-only'],{cwd:root,stdio:'inherit'});
  }
  if(publish && changed){
    git('add','--',rel);
    git('commit','--only','-m','chore(时政): 更新 '+result.items.length+' 篇','--',rel);
    git('push','origin','main');
  }
}
