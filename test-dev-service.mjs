// 用构造的请求验证本机边界，只读静态入口，不监听端口或连接外网。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import path from 'node:path';
import {HOST,serviceAccess,localPath,publicFile,readText} from './lib/dev-service.mjs';

const request=(headers={},remoteAddress=HOST)=>({socket:{localPort:3040,remoteAddress},headers:{host:'127.0.0.1:3040',...headers}});
test('仅接受回环及同源请求，兼容浏览器、命令行和临时端口',()=>{
  const check=serviceAccess();
  assert.equal(check(request()),200);
  assert.equal(check(request({host:'localhost:3040',origin:'http://localhost:3040','sec-fetch-site':'same-origin'})),200);
  assert.equal(check(request({referer:'http://127.0.0.1:3040/next/'})),200);
  assert.equal(check(request({},'192.0.2.1')),403);
  for(const headers of [{origin:'null'},{host:'other.invalid:3040'},{origin:'http://127.0.0.1:3000'},{'sec-fetch-site':'cross-site'},{'sec-fetch-site':'same-site'},{referer:'https://docs.invalid'},{host:'localhost:3000'},{referer:'invalid'}]){
    assert.equal(check(request(headers)),403);
  }
});
test('自选的本机密码覆盖所有页面和接口，不替代来源校验',()=>{
  assert.throws(()=>serviceAccess('short'));
  const check=serviceAccess('local-fixture-000000');
  assert.equal(check(request()),401);
  const authorization='Basic '+Buffer.from('shangan:local-fixture-000000').toString('base64');
  assert.equal(check(request({authorization})),200);
  assert.equal(check(request({authorization,origin:'null'})),403);
});
test('静态页保留目录入口，缺失资源、临时文件及格式错误独立处理',()=>{
  const root=path.resolve('public');
  assert.ok(publicFile(root,'/next/').endsWith(path.join('next','index.html')));
  assert.equal(publicFile(root,'/missing-fixture.json'),null);
  assert.equal(localPath('/next/?q=练习').url.searchParams.get('q'),'练习');
  for(const target of ['/%','/a%00b','//other.invalid/','/test%5Citem','/.hidden']) assert.throws(()=>localPath(target));
});
test('分片中文、空请求、请求体字节上限',async()=>{
  function req(data,headers={}){return Object.assign(Readable.from(data),{headers});}
  const bytes=Buffer.from('学习记录');
  assert.equal(await readText(req([bytes.subarray(0,4),bytes.subarray(4)]),12),'学习记录');
  assert.equal(await readText(req([])),'');
  await assert.rejects(readText(req([bytes]),11),{status:413});
  await assert.rejects(readText(req([],{'content-length':'12'}),11),{status:413});
});

import {aiUrl,validateAgent,serviceUrl,visionAgent} from './public/lib/endpoints.js';
test('AI 保存及识图只使用对应服务的密钥，技能下载仅用 HTTPS',()=>{
  const before={api_key:'fixture',base_url:'https://a.invalid/v1'};
  assert.equal(validateAgent(before,{base_url:'https://a.invalid/v2'}),'');
  assert.match(validateAgent(before,{base_url:'https://b.invalid/v2'}),/重新填写/);
  assert.match(validateAgent(before,{base_url:'https://b.invalid/v2',api_key:'sk-****'}),/重新填写/);
  assert.equal(validateAgent(before,{base_url:'https://b.invalid/v2',api_key:'manual'}),'');
  assert.equal(visionAgent({base_url:'https://b.invalid/v2'},before).api_key,undefined);
  assert.equal(visionAgent({base_url:'https://a.invalid/v2'},before).api_key,'fixture');
  assert.equal(aiUrl('http://127.0.0.1:9292/v1').port,'9292');
  assert.equal(serviceUrl('http://127.0.0.1:9292/file.zip'),null);
  for(const value of ['http://remote.invalid/v1','file://tmp','https://foo:bar@a.invalid/v1','https://a.invalid/v1?data=value','https://a.invalid/#rest']){
    assert.equal(aiUrl(value),null);
  }
});
