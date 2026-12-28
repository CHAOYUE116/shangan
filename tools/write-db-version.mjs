#!/usr/bin/env node
// node tools/write-db-version.mjs [主.次.修订-YYYYMMDD-HHmm] [--check]
// 省略版本号只核算行数。--check 只读校验，不覆盖标记。
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';
import {writeDbVersion} from './lib/db-version.mjs';
const {values,positionals}=parseArgs({options:{check:{type:'boolean'}},allowPositionals:true});
if(positionals.length>1)throw Error('只允许一个题库版本');
const dir=fileURLToPath(new URL('../app-assets/',import.meta.url));
console.log('db-version.txt',writeDbVersion(dir,{version:positionals[0],check:values.check}));
