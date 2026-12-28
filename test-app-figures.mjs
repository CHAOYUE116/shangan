import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';
await withApp(async ({page,imgs})=>{
 // 对比原库最大一张图的字节摘要，覆盖 Android CursorWindow 分片路径。
 const largest=imgs.prepare('SELECT key,blob FROM images ORDER BY length(blob) DESC LIMIT 1').get();
 const {createHash}=await import('node:crypto');
 const expected=createHash('sha256').update(largest.blob).digest('hex');
 const actual=await page.evaluate(async key=>{
   const r=window.__LOCAL_IMAGES__.formula(key);
   const hash=await crypto.subtle.digest('SHA-256',r.blob);
   const bitmap=await createImageBitmap(new Blob([r.blob],{type:r.mime}));
   bitmap.close();
   return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
 },largest.key);
 assert.equal(actual,expected);
 console.log('✓ 最大题图原始字节及解码',largest.blob.length);
 const external=[];
 page.on('request',req=>{if(req.resourceType()==='image'&&/^https?:\/\/(?!localhost\b)/i.test(req.url()))external.push(new URL(req.url()).pathname);});
 const report=await page.evaluate(async()=>{
  const list=[];
  for(const id of [4451,2390701,5692309,19070493,12118354,7935,40320269]){
    const q=await api('/api/question?id='+id);
    startPractice([q],'离线图像检查',q.subject);
    const body=document.querySelector('#p-body');
    const analysis=document.createElement('div');
    analysis.innerHTML=renderRichText(q.analysisHtml||q.analysis||'');
    body.appendChild(analysis);
    const pictures=[...body.querySelectorAll('img')];
    const status=await Promise.all(pictures.map(img=>img.decode().then(()=>img.naturalWidth>0,()=>false)));
    list.push({id,images:pictures.length,loaded:status.filter(Boolean).length,options:body.querySelectorAll('[data-opt] img').length,
      errors:body.querySelectorAll('.img-placeholder').length,math:analysis.textContent.includes('≈')});
    S.practice.open=false;clearInterval(S.practice.timer);clearSession();document.querySelector('#practice').hidden=true;
  }
  const scratch=document.createElement('template');
  scratch.innerHTML='<img src="https://fb.fenbike.cn/api/planet/accessories/formulas?latex=unknown_key_">';
  const host=scratch.content;
  hydrateImages(host.firstElementChild);
  const placeholder=host.querySelector('.img-placeholder')?.textContent;
  return {list,placeholder};
 });
 for(const r of report.list) {
  assert.equal(r.loaded,r.images,JSON.stringify(r));assert.equal(r.errors,0,JSON.stringify(r));
  if ([2390701,5692309].includes(r.id))assert.equal(r.options,4,JSON.stringify(r));
  if([4451,19070493].includes(r.id))assert.ok(r.images>0);
  if(r.id===40320269)assert(r.math);
 }
 assert.equal(report.placeholder,'图片暂不可用');
 const keys=imgs.prepare("SELECT key FROM images WHERE length(blob)<4000 AND key NOT GLOB '*[^a-zA-Z0-9_-]*' LIMIT 170").all().map(x=>x.key);
 const usage=await page.evaluate(keys=>{
    const fragment=document.createElement('template');
    for(const key of keys)fragment.innerHTML=safeHtml('<img src="//fb.fenbike.cn/api/planet/accessories/formulas?latex='+key+'">');
    return images.usage();
 },keys);
 assert(usage.entries<=128 && usage.chars<=8*1024*1024 && usage.entries>0);
 if(process.argv.includes('--full')) {
   const census=await page.evaluate(async()=>{
     const index=await fetch('image-index.json').then(res=>res.json());
     const refs=[...Object.keys(index.files),...Object.keys(index.alias)];
     let loaded=0;
     for(let i=0;i<refs.length;i+=40) {
       const host=document.createElement('div');
       const html=refs.slice(i,i+40).map(name=>'<img src="'+(name.startsWith('i:')?name.slice(2):'//fb.fenbike.cn/api/planet/accessories/formulas?latex='+name.slice(2))+'">').join('');
       host.innerHTML=safeHtml(html);
       const results=await Promise.all([...host.querySelectorAll('img')].map(el=>el.decode().then(()=>el.naturalWidth>0,()=>false)));
       loaded+=results.filter(Boolean).length;
     }
     return {total:refs.length,loaded};
   });
   assert.equal(census.loaded,census.total); console.log('✓ 每个补图标识经真实渲染后解码',census);
 }
 assert.deepEqual(external,[],'不应向外站请求图片');
 console.table(report.list);
 console.log('✓ 缓存上限、单图根节点和离线降级',usage);
});
