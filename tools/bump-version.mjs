#!/usr/bin/env node
// 用法见 README。版本同步不修改已发布清单、题库标记或本机数据。
import {fileURLToPath} from 'node:url';
import {applyVersions,verifyVersions,versionPlan} from './lib/project-version.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const args=process.argv.slice(2);
if(args.length===1 && args[0]==='--check') {
  console.log('本地版本一致',verifyVersions(root));
} else {
  const [version,code,mode]=args;
  if(!/^\d+$/.test(code||'') || (mode && mode!=='--dry-run') || args.length>3)
    throw Error('用法 node tools/bump-version.mjs <versionName> <versionCode> [--dry-run] 或 --check');
  const plan=versionPlan(root,{version,versionCode:Number(code)});
  console.log('当前',plan.current,'目标',plan.next,'计划更新',plan.jobs.map(job=>job.relative));
  if(mode!=='--dry-run') {
    applyVersions(plan);
    console.log('版本回读一致',verifyVersions(root));
  }
}
