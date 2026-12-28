import assert from 'node:assert/strict';
import { withApp } from './tools/tests/with-app.mjs';

await withApp(async ({page}) => {
  const result = await page.evaluate(async () => {
    const checks=[];
    const ok=(v,name)=>{ if(!v)throw Error(name);checks.push(name); };
    const calls=[];
    const s={state:'uptodate',localVersion:'0.5.59-20261117-2100',remoteVersion:'0.5.59-20261117-2100',
      currentVersionName:'1.0.1',currentVersionCode:301,newAppVersion:'1.0.1',newAppVersionCode:301};
    window.AppUpdate={
      status:()=>JSON.stringify(s),
      checkApp:(urls,download)=>calls.push({type:'app',urls:JSON.parse(urls),download}),
      reset:()=>{},start:()=>calls.push({type:'tiku'}),downloadApp:()=>calls.push({type:'apk'}),
    };
    const clear=()=>localStorage.removeItem('sg_silent_check');
    const silent=async()=>{clear();await window.__SILENT_CHECK__();};
    s.state='error';await silent();
    ok(!localStorage.getItem('sg_silent_check'),'离线失败不消耗六小时检查机会');
    s.state='uptodate';await silent();
    ok(!S.updateHint && !!localStorage.getItem('sg_silent_check'),'同版安静');
    await window.__SILENT_CHECK__();
    ok(calls.length===2,'六小时内不重复查询');
    s.remoteVersion='0.5.60-20261117-2140'; s.cachedManifest=true;
    await silent();
    ok(S.updateHint.tiku===s.remoteVersion && !localStorage.getItem('sg_silent_check'),'缓存可提示，联网后仍重试');
    s.cachedManifest=false;s.newAppVersionCode=302;s.newAppAvailable=true;
    await silent();
    ok(S.updateHint.appKey==='1.0.1#302' && S.updateHint.app==='1.0.1','同名高版本号');
    ok(calls.every(x=>x.type==='app' && !x.download),'静默检查不下载');
    await new Promise(resolve=>setTimeout(resolve,700));
    $('#sheet [data-upd="bg"]').click();
    ok(calls.at(-1).download && calls.at(-1).type==='app','后台下载独立准备安装包');
    checkUpdate('app');
    ok(calls.at(-1).type==='app' && !calls.at(-1).download,'手动检查 App 不下载题库');
    clearInterval(checkUpdate._t); closeSheet();
    checkUpdate('tiku');
    ok(calls.at(-1).type==='tiku','题库手动更新仍可用');
    clearInterval(checkUpdate._t); closeSheet();
    return checks;
  });
  assert.equal(result.length,9);
  console.log('✓',result.join('、'));
});
