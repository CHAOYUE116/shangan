#!/usr/bin/env node
// 输出 JSON，供构建存档。不会修改仓库或读取签名私钥。
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {buildSource} from './lib/build-source.mjs';
import {apkPath} from './lib/apk-audit.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const {values:opts}=parseArgs({options:{apk:{type:'string'},variant:{type:'string',default:'prod'},
  debug:{type:'boolean'},'lab-apk':{type:'string'}}});
const kind=opts.debug?'debug':'release';
apkPath(root,opts.variant,kind);
const apks=[];
if(opts.apk)apks.push({file:opts.apk,variant:opts.variant,kind});
if(opts['lab-apk'])apks.push({file:opts['lab-apk'],variant:'lab',kind});
console.log(JSON.stringify(buildSource(root,apks),null,2));
