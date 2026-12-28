#!/usr/bin/env node
// 默认预检。--apply 执行有备份的源库回填，累计满 3000 条时生成独立候选目录。
// --apply --force 忽略阈值。此工具不替换成品，不上传。
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {stageAnalysis} from './lib/analysis-candidate.mjs';
import {validateManifest} from './lib/release-manifest.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const {values:opts}=parseArgs({options:{apply:{type:'boolean'},dry:{type:'boolean'},force:{type:'boolean'}}});
if(opts.apply && opts.dry)throw Error('不能同时指定 --dry 和 --apply');
const run=(tool,...args)=>execFileSync(process.execPath,['tools/'+tool+'.mjs',...args],{
  cwd:root,stdio:'inherit',windowsHide:true,
});
function empty(){
  const db=new DatabaseSync(path.join(root,'tiku.db'),{readOnly:true});
  try{return db.prepare("SELECT COUNT(*) n FROM questions WHERE trim(coalesce(analysis,''))=''").get().n;}
  finally{db.close();}
}
const stateFile=path.resolve(root,'../research/analysis-cycle-state.json');
const state=fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):{pending:0};
if(!Number.isSafeInteger(state.pending)||state.pending<0)throw Error('待发版数量无效');
function save(){
  const temp=stateFile+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(state,null,2)+'\n',{flag:'wx'});
  fs.renameSync(temp,stateFile);
}
const before=empty();
run('backfill-from-api',...(opts.apply?['--apply']:[]));
if(opts.apply){
  state.pending+=Math.max(0,before-empty());
  save();
}
run('verify-analysis');
run('audit-analysis-fit','--limit','0');
console.log('累计补充解析',state.pending);
if(!opts.apply || (!opts.force && state.pending<3000))process.exit(0);
const staged=stageAnalysis(root);
if(!staged.changed){ console.log('没有可精确匹配的空解析');process.exit(0); }
const current=validateManifest(JSON.parse(fs.readFileSync(path.join(root,'release/manifest.json'),'utf8')));
if(current.tiku.dbVersion===staged.from && current.tiku.full.sha256===staged.baseSha256){
  run('build-tiku-delta','--old',staged.original,'--new',staged.file,'--from',staged.from,'--to',staged.to,'--out',path.join(staged.dir,'release'));
}else console.log('缺少已发布的同版本基准库，跳过增量');
state.pending=0;
state.candidate=path.basename(staged.dir);
save();
console.log('候选目录',staged.dir,'回填',staged.changed,'条。请先核对，再单独发版。');
