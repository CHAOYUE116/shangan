// 不访问外部频道。请求只交给内存版处理器，旧版测试数据由本文件构造。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {drafts,prepare,minimal,submit} from './public/lib/feedback.js';
import {summaries,appendSummary} from './tools/pull-feedback.mjs';
import worker from './tools/feedback-worker/src/index.js';

const sample={questionId:'1234',paperId:'35',reasons:['image','image','other','ignored'],note:'个人说明',expect:'B',
  question:{stem:'不发送题干'},selected:1,device:'fixture'};
const reduced={questionId:'1234',paperId:'35',reasons:['image','other']};
test('白名单和确认回执',async()=>{
  const plan=prepare(sample);
  assert.deepEqual(plan.item,reduced);
  assert.deepEqual(JSON.parse(plan.body.message),reduced);
  assert.throws(()=>minimal({questionId:'unknown'}));
  for(const url of ['http://feedback.invalid/report','https://ntfy.sh/report','https://other.invalid/other'])assert.throws(()=>prepare(sample,url));
  await assert.rejects(submit(plan,{request:async()=>({status:200,data:{}})}));
  await submit(plan,{request:async()=>({status:200,data:{id:'test',topic:plan.body.topic}})});
});
test('旧队列读取无副作用、只改选中项、并发更新拒绝覆盖',()=>{
  let value=JSON.stringify([sample,{questionId:'55'}]);
  const store=drafts({getItem:()=>value,setItem:(_,v)=>{value=v;}});
  const refs=store.list();assert.equal(JSON.parse(value)[0].selected,1);
  store.remove(refs[0]);
  assert.throws(()=>store.remove(refs[1]));
  assert.equal(store.list()[0].row.questionId,'55');
  store.save(null,sample);assert.equal(store.list()[1].row.question,undefined);
  value='bad data';
  assert.throws(()=>store.save(null,sample));
  assert.equal(value,'bad data');
  value=JSON.stringify(Array.from({length:50},()=>sample));
  assert.throws(()=>store.save(null,sample));
  assert.equal(store.list().length,50);
});
test('旧消息与新消息都只生成不含快照或文字的摘要，禁止写入仓库',()=>{
  const row=(id,message)=>JSON.stringify({id,time:12,event:'message',message});
  const old=row('a','说明\n---\n'+JSON.stringify(sample));
  const next=row('b',JSON.stringify(sample));
  const result=summaries([old,old,'broken',next].join('\n'));
  assert.deepEqual(result,['a','b'].map(id=>({id,time:12,...reduced})));
  assert.throws(()=>appendSummary('for-test.jsonl',[]),/仓库/);
  const config=fs.readFileSync('.github/workflows/feedback-collect.yml','utf8');
  assert.doesNotMatch(config,/git (add|push|commit)|--append|--json|contents: write|schedule:/);
});
test('私有接收端只保存经预览的字段，30 天自动过期，无读取入口',async()=>{
  const plan=prepare(sample,'https://feedback.invalid/report');
  assert.deepEqual(plan.item,{...reduced,note:'个人说明',expect:'B'});
  const stored=[];
  const env={FEEDBACK:{put:async(...args)=>stored.push(args)}};
  const send=async(input,options={},target=env)=>worker.fetch(new Request(plan.url,{
    method:'POST',body:JSON.stringify(input),headers:{'content-type':'application/json',origin:'https://localhost',...options},
  }),target);
  assert.equal((await send(plan.body)).status,201);
  const [key,text,limit]=stored[0];
  assert.match(key,/^report-/);assert.equal(limit.expirationTtl,30*86400);
  const {received,...saved}=JSON.parse(text);assert.ok(received);assert.deepEqual(saved,plan.body);
  assert.equal((await worker.fetch(new Request(plan.url),env)).status,405);
  assert.equal((await send(sample)).status,400);
  assert.equal((await send(plan.body,{origin:'https://other.invalid'})).status,403);
  assert.equal((await send(plan.body,{},{})).status,503);
  assert.equal((await send({...plan.body,note:'a'.repeat(9000)})).status,413);
  assert.equal((await send(plan.body,{},{FEEDBACK:{put:async()=>{throw Error('offline');}}})).status,503);
  assert.equal(stored.length,1);
});
