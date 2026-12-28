import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';

await withApp(async({page,boot})=>{
  const outside=[];
  page.on('request',r=>{if(/ntfy|feedback\.json|not-a-receiver\.invalid/.test(r.url()))outside.push(r.method());});
  await page.evaluate(()=>{
    localStorage.setItem('sg_fb_cfg',JSON.stringify({cfg:{provider:'webhook',url:'https://not-a-receiver.invalid/report'}}));
    localStorage.setItem('sg_fb_q',JSON.stringify([{questionId:'4451',reasons:['image'],note:'<b>旧说明</b>',question:{stem:'旧题干'}}]));
  });
  await boot();
  const passed=await page.evaluate(async()=>{
    const checked=[];
    const check=(value,label)=>{if(!value)throw Error(label);checked.push(label);};
    const click=css=>{const el=document.querySelector(css);if(!el)throw Error('找不到控件 '+css);el.click();};
    const read=()=>JSON.parse(localStorage.getItem('sg_fb_q')||'[]');
    const wait=async()=>new Promise(resolve=>setTimeout(resolve,35));
    check(read()[0]?.question?.stem==='旧题干','旧版队列在启动后原样保留');
    go('me');await wait();click('[data-act="correction-drafts"]');
    check(!document.querySelector('#sheet p b')&&document.querySelector('#sheet').textContent.includes('<b>'),'旧队列说明转义');
    click('[data-review="0"]');click('#fb-preview');
    const message=()=>document.querySelector('#fb-message').innerText;
    check(message().includes('4451')&&!message().includes('说明')&&!message().includes('旧题干'),'旧记录预览去除快照与说明');
    click('#fb-edit');click('#fb-list');click('[data-drop="0"]');
    check(!read().length,'明确取消才删除旧草稿');
    closeSheet();
    const row=await api('/api/question?id=2056968&paperId=84414');
    startPractice([row],'纠错测试',row.subject);
    openCorrection();
    click('[data-fb="option"]');
    document.querySelector('#correction-text').value='私密说明';
    document.querySelector('#correction-expect').value='建议答案';
    click('#fb-preview');
    check(message().includes('84414')&&message().includes('选项')&&!message().includes('私密'),'预览与可公开字段对应');
    check(document.querySelector('#sheet').textContent.includes('ntfy.sh')&&document.querySelector('#sheet').textContent.includes('公开频道'),'明确告知接收方及公开性');
    click('#fb-edit');
    check(document.querySelector('#correction-text').value==='私密说明','修改时保留未提交文字');
    click('#fb-preview');click('#fb-save');
    check(read().length===1&&read()[0].note==='私密说明'&&!read()[0].question,'只存本机草稿');
    const attempts=[];
    let fail=true;
    window.Capacitor.Plugins.CapacitorHttp={request:async options=>{
      attempts.push(options);await wait();
      if(fail)throw Error('offline');
      return {status:200,data:{topic:options.data.topic,id:'fixture'}};
    }};
    feedback.list();click('[data-review="0"]');click('#fb-preview');click('#fb-confirm');click('#fb-confirm');
    await wait();await wait();
    check(attempts.length===1&&document.querySelector('#fb-status').innerText.includes('不会自动重试'),'断网与重复点击');
    const out=attempts[0];
    const summary=JSON.parse(out.data.message);
    check(out.url==='https://ntfy.sh'&&out.disableRedirects&&!JSON.stringify(out).includes('私密')&&
      Object.keys(summary).sort().join(',')==='paperId,questionId,reasons'&&summary.reasons.join(',')==='option','公开发送白名单及地址固定');
    fail=false;click('#fb-confirm');await wait();await wait();
    check(attempts.length===2&&read()[0]?.note==='私密说明','发送摘要后保留未公开的本机文字');
    feedback.list();click('[data-drop="0"]');closeSheet();
    openCorrection();click('[data-fb="answer"]');click('#fb-save');
    feedback.list();click('[data-review="0"]');click('#fb-preview');click('#fb-confirm');await wait();await wait();
    check(read().length===0&&attempts.length===3,'仅在确认成功后移除已发草稿');
    return checked;
  });
  assert.deepEqual(outside,[]);
  console.log('✓',passed.length,passed.join('、'),'实际发往第三方的请求为 0');
});
