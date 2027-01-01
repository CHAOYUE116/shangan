import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';

// 必须先在相邻题存一条笔记，才能识别“保存成功但写错题”的情况。
await withApp(async({page})=>{
  const launch=()=>page.evaluate(async()=>{
    const qs=await fetchQuestions([1285,1293],[47,47]);
    if(qs.length!==2||qs[0].answerIndex!==3)throw Error('测试样题不匹配');
    S.settings.instant=true;
    S.settings.autoNext=true;
    startPractice(qs,'笔记回归','公务员·行测','new');
  });
  const notes=()=>page.evaluate(async()=>Promise.all([1285,1293].map(async id=>
    (await api('/api/notes?qid='+id)).list[0]?.note||'')));
  await page.evaluate(()=>api('/api/notes',{method:'POST',body:JSON.stringify({questionId:1293,note:'第二题原笔记'})}));
  await launch();
  await page.locator('[data-opt="3"]').click();
  await page.waitForFunction(()=>S.practice.feedback?.ok===true);
  await page.locator('#p-actions [data-act=note-edit]').click();
  await page.fill('#note-text','第一题新笔记');
  await page.waitForTimeout(1450);
  const before=await page.evaluate(()=>[S.practice.idx,$('#sheet').innerText]);
  await page.locator('[data-act=note-save]').click();
  await page.waitForFunction(()=>$('#sheet').hidden);
  assert.deepEqual(await notes(),['第一题新笔记','第二题原笔记']);
  assert.equal(before[0],0);
  assert.match(before[1],/第 1 题/);
  // 即使页面被其他事件推进，已经打开的编辑器也只能保存到最初选中的题。
  await page.evaluate(async()=>{await openNoteEditor();moveToQuestion(1)});
  await page.fill('#note-text','绑定的是第一题');
  await page.locator('[data-act=note-save]').click();
  await page.waitForFunction(()=>$('#sheet').hidden);
  assert.deepEqual(await notes(),['绑定的是第一题','第二题原笔记']);
  const fail=await page.evaluate(async()=>{
    const call=window.__LOCAL_API_PROMISE__;
    window.__LOCAL_API_PROMISE__=Promise.resolve(async()=>{throw Error('模拟读取失败')});
    try{await openNoteEditor();return [!!$('#note-text'),!!$('#sheet [data-act="note-save"]'),$('#toast').innerText];}
    finally{window.__LOCAL_API_PROMISE__=call;closeSheet()}
  });
  assert.deepEqual(fail.slice(0,2),[false,false]);assert.match(fail[2],/笔记/);
  assert.deepEqual(await notes(),['绑定的是第一题','第二题原笔记']);
  const stale=await page.evaluate(async()=>{
    const call=window.__LOCAL_API_PROMISE__;
    let release;
    window.__LOCAL_API_PROMISE__=Promise.resolve(()=>new Promise(r=>release=r));
    try{
      const job=openNoteEditor();await Promise.resolve();
      window.__LOCAL_API_PROMISE__=call;
      moveToQuestion(0);release({list:[]});await job;
      return !$('#note-text');
    }finally{window.__LOCAL_API_PROMISE__=call;closeSheet()}
  });
  assert.equal(stale,true,'过期的查笔记响应不能打开编辑框');
  await launch();
  await page.locator('[data-opt="3"]').click();
  await page.waitForFunction(()=>S.practice.idx===1);
  await page.evaluate(()=>leavePractice());
  await launch();
  await page.locator('[data-opt="3"]').click();
  await page.waitForFunction(()=>S.practice.feedback?.ok===true);
  await page.locator('#p-card-btn').click();await page.waitForTimeout(1400);
  assert.equal(await page.evaluate(()=>S.practice.idx),0);
  await page.evaluate(()=>{closeSheet();leavePractice()});
  await launch();await page.locator('[data-opt="3"]').click();
  await page.waitForFunction(()=>S.practice.feedback?.ok===true);
  await page.locator('#p-actions [data-act=note-edit]').dispatchEvent('pointerdown',{pointerType:'touch'});
  await page.waitForTimeout(1350);
  assert.equal(await page.evaluate(()=>S.practice.idx),0,'手指已按下笔记按钮，不能等到抬起才暂停翻题');
  console.log('✓ 快速编辑、强制切题、读取失败、过期回复、正常自动翻页、答题卡暂停');
});
