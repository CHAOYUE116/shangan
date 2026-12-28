import fs from 'node:fs';
import assert from 'node:assert/strict';
import {validateManifest, compareVersion, updateRoute} from './tools/lib/release-manifest.mjs';

const config = JSON.parse(fs.readFileSync(new URL('./release/manifest.json',import.meta.url)));
validateManifest(config);
const {tiku:t}=config;
assert.equal(updateRoute(config,t.dbVersion),null);
assert.equal(updateRoute(config,'99.0.0'),null);
assert.equal(compareVersion('0.5.9','0.5.10'),-1);
const versions = ['', '0.1.0', '0.2.0','0.3.1','0.4.0',
  ...Array.from({length:60},(_,n)=>'0.5.'+n+'-20261110-0000')];
for (const version of versions) {
  const route=updateRoute(config, version);
  assert.ok(route?.url && route.sha256 && route.gzSha256);
  if (route.from) assert.equal(route.to,t.dbVersion);
}
const withDelta=structuredClone(config);
withDelta.tiku.delta = [{...t.full,from:'0.5.57',to:t.dbVersion}];
validateManifest(withDelta);
assert.equal(updateRoute(withDelta,'0.5.57'),withDelta.tiku.delta[0]);
assert.equal(updateRoute(withDelta,'0.5.55'),withDelta.tiku.full);
for (const mutate of [
  m=>delete m.tiku.full.url, m=>m.tiku.full.size=0, m=>m.tiku.full.sha256='',
  m=>m.tiku.full.gzSha256=m.tiku.full.sha256, m=>m.tiku.rows=1,
  m=>m.tiku.delta[0].to='0.5.58', m=>m.tiku.delta.push(m.tiku.delta[0]),
  m=>m.tiku.delta[0].url='http://example.invalid/a.gz', m=>m.tiku.delta[0].rawSize=-1,
  m=>m.app.code=-1, m=>m.images.gzSize=1,
]) {
  const draft=structuredClone(withDelta);
  mutate(draft);
  assert.throws(()=>validateManifest(draft));
}
console.log('✓ 更新清单，'+versions.length+' 个旧版本入口，同版/较新版不降级，增量直达和全量兜底，11 种错误元数据');
