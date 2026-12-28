#!/usr/bin/env node
// 手动拉取公开摘要。仅保留题号、卷号、类型和去重标识，兼容旧消息而不导出旧题干与说明。
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {minimal,TOPIC} from '../public/lib/feedback.js';

export function summaries(text){
  const unique=new Map();
  for(const line of text.split('\n')){
    try{
      const row=JSON.parse(line);
      if(row.event!=='message' || !/^[a-zA-Z0-9_-]{1,80}$/.test(row.id))continue;
      const payload=JSON.parse(String(row.message||'').split('\n---\n').pop());
      const item=minimal(payload);
      unique.set(row.id,{id:row.id,time:Number(row.time)||0,...item});
    }catch{ /* 无效或与本项目无关的消息 */ }
  }
  return [...unique.values()];
}

export function appendSummary(filename,items){
  const destination=path.resolve(filename);
  if(!destination.endsWith('.jsonl'))throw Error('摘要文件需要使用 .jsonl 扩展名');
  const parent=fs.realpathSync(path.dirname(destination));
  for(let dir=parent;;dir=path.dirname(dir)){
    if(fs.existsSync(path.join(dir,'.git')) || (fs.existsSync(path.join(dir,'public','next')) && fs.existsSync(path.join(dir,'server.mjs'))))
      throw Error('请在代码仓库以外的私人目录保存摘要');
    if(path.dirname(dir)===dir)break;
  }
  const known=new Set();
  if(fs.existsSync(destination)){
    const s=fs.lstatSync(destination);
    if(!s.isFile() || s.isSymbolicLink() || s.nlink!==1)throw Error('需要普通文件');
    for(const line of fs.readFileSync(destination,'utf8').split('\n')){
      if(!line.trim())continue;
      const row=JSON.parse(line);
      if(!row.id || !row.questionId || row.payload||row.note||row.question)throw Error('请为公开摘要指定单独的新文件');
      known.add(row.id);
    }
  }
  const fresh=items.filter(row=>!known.has(row.id));
  if(fresh.length)fs.appendFileSync(destination,fresh.map(row=>JSON.stringify(row)).join('\n')+'\n',{mode:0o600});
  return fresh.length;
}

async function run(args){
  const arg=(key,value='')=>{const i=args.indexOf('--'+key);return i>=0?args[i+1]:value;};
  const since=arg('since','12h');
  if(!/^\d{1,3}[mhd]$/.test(since))throw Error('请指定有效时间范围');
  if(args.some(s=>['--topic','--base'].includes(s)))throw Error('只可读取本版本公开摘要频道');
  const url='https://ntfy.sh/'+TOPIC+'/json?poll=1&since='+since;
  const res=await fetch(url,{signal:AbortSignal.timeout(20000),redirect:'error'});
  if(!res.ok)throw Error('读取摘要失败 '+res.status);
  const data=summaries(await res.text());
  if(args.includes('--append'))console.log('新增公开摘要',appendSummary(arg('append'),data));
  if(args.includes('--json'))console.log(JSON.stringify(data,null,2));
  else console.log('收到公开纠错摘要',data.length);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)await run(process.argv.slice(2));
