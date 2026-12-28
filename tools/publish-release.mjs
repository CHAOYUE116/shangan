#!/usr/bin/env node
// 仅上传已列在同目录 manifest.json 中的候选文件。--dry 不读取令牌、不联网。
import {parseArgs} from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {releaseFiles} from './lib/release-files.mjs';
import {githubTransport,uploadRelease} from './lib/release-upload.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const str={type:'string'};
const {values:o}=parseArgs({options:{tag:str,name:str,dir:str,files:str,proxy:str,'body-file':str,body:str,dry:{type:'boolean'}}});
const dir=path.resolve(o.dir||path.resolve(root,'../dist/release'));
const names=(o.files || '').split(',').map(s=>s.trim()).filter(Boolean);
const body=o['body-file']?fs.readFileSync(o['body-file'],'utf8'):o.body;
const files=releaseFiles(root,dir,names,o.tag);
console.log('发布前校验通过',o.tag,files.map(f=>f.name));
if(!o.dry){
  const send=githubTransport(process.env.GH_TOKEN,o.proxy ?? 'http://127.0.0.1:18926');
  uploadRelease({tag:o.tag,name:o.name,files,body},send);
}
