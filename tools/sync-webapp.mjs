#!/usr/bin/env node
// 网页、Android 和 --check 复用同一清单。--assets 为兼容旧命令保留，默认校验原生库。
// --web-only 可独立生成 Web 目录，--no-assets 跳过本地题图、技能包、数据库及其报告。
import {fileURLToPath} from 'node:url';
import {assetPlan,syncAssets} from './lib/asset-plan.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const flags=new Set(process.argv.slice(2));
const check=flags.has('--check');
try{
  for(const name of flags)if(!['--check','--assets','--no-assets','--web-only','--politics-only'].includes(name))throw Error('未知参数 '+name);
  const jobs=assetPlan(root,{withAssets:!flags.has('--no-assets'),webOnly:flags.has('--web-only'),politicsOnly:flags.has('--politics-only')});
  const result=syncAssets(jobs,{check});
  console.log(check?'同步校验通过':'资源同步完成',result.sources,'个来源',result.total,'个目标',result.changes,'处更新');
}catch(error){
  console.error('同步未完成',error.message);
  process.exitCode=1;
}
