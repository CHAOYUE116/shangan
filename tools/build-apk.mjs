#!/usr/bin/env node
// 构建结束后校验包身份、签名和每一项资产，避免增量构建沿用旧前端或旧库。
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';
import {apkPath,expectedAssets,verifyApk} from './lib/apk-audit.mjs';
import {verifyVersions} from './lib/project-version.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const android=fileURLToPath(new URL('../../app-shangan/android/',import.meta.url));
const {values:opts}=parseArgs({options:{
  variant:{type:'string',default:'prod'},debug:{type:'boolean'},
  'verify-only':{type:'boolean'},apk:{type:'string'},offline:{type:'boolean'},
}});
const variant=opts.variant,kind=opts.debug?'debug':'release';
const built=apkPath(root,variant,kind);
if(opts.apk && !opts['verify-only'])throw Error('--apk 只用于 --verify-only');
verifyVersions(root);
if(!opts['verify-only']){
  expectedAssets(root);
  const cap=s=>s[0].toUpperCase()+s.slice(1);
  const task=':app:assemble'+cap(variant)+cap(kind);
  const win=process.platform==='win32';
  const args=win?['/d','/c','gradlew.bat']:['./gradlew'];
  // 不清理其他变体的中间目录。强制执行本变体的资源合并。
  args.push(':app:merge'+cap(variant)+cap(kind)+'Assets','--rerun',task);
  if(opts.offline)args.push('--offline');
  const env={...process.env};
  if(win && !env.JAVA_HOME)env.JAVA_HOME='D:/dev/jdk17';
  execFileSync(win?'cmd.exe':'sh',args,{cwd:android,env,stdio:'inherit',windowsHide:true});
}
console.log(JSON.stringify(verifyApk(root,opts.apk || built,{variant,kind}),null,2));
