// 固定小样本，通过临时目录验证候选内容，测试期间无远端抓取、提交或推送。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {validatePolitics,mergePolitics} from './public/lib/politics.js';
import {savePolitics} from './tools/lib/politics-store.mjs';
const data={updatedAt:'2026-01-08',items:Array.from({length:6},(_,i)=>({
  id:String(i+1),title:'样例'+i,date:'2026-01-0'+(i+1),text:'正文'.repeat(180),
  practice:[{no:1,stem:'样题',options:['甲','乙'],answer:'B'}],
}))};
test('旧稿补历史，新稿补内容，空练习不覆盖已校验的答案',()=>{
  const older={updatedAt:'2026-01-01',items:[{...data.items[0],title:'旧稿'},{...data.items[1],id:'18'}]};
  const merged=mergePolitics(data,older);
  assert.equal(merged.count,7);
  assert.equal(merged.items.find(i=>i.id==='1').title,'样例0');
  assert.equal(mergePolitics(data,{updatedAt:'2026-02-01',items:[{...data.items[1],practice:[]}]}).items.find(i=>i.id==='2').practice.length,1);
  for(const change of [{id:'bad'},{date:'2026-02-31'},{text:''},{practice:[{no:1,stem:'样题',options:['甲','乙'],answer:'C'}]}]){
    assert.throws(()=>validatePolitics({items:[{...data.items[0],...change}]}));
  }
});
test('重复同步不写入，候选校验失败保留原文件',()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'shangan-article-'));
  const dest=path.join(temp,'politics.json');
  try{
    assert.ok(savePolitics(dest,data));
    const before=fs.readFileSync(dest);
    assert.equal(savePolitics(dest,{...data,updatedAt:'2026-01-30'}),false);
    assert.throws(()=>savePolitics(dest,{items:[{...data.items[0],text:'短'}]}));
    assert.deepEqual(fs.readFileSync(dest),before);
    assert.deepEqual(fs.readdirSync(temp),['politics.json']);
  }finally{if(fs.existsSync(dest))fs.unlinkSync(dest);fs.rmdirSync(temp);}
});
test('发布时政数据及练习均通过相同校验',()=>{
  const actual=JSON.parse(fs.readFileSync(new URL('./release/politics.json',import.meta.url)));
  assert.ok(validatePolitics(actual,{strict:true}).items.length>=6);
});
