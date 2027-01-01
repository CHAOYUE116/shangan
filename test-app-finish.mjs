import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';

await withApp(async({page,boot})=>{
  const press=act=>page.locator('[data-act="'+act+'"]:visible').first().click();
  const swipe=async()=>page.evaluate(()=>{
    const body=$('#p-body');
    for (const [type,x] of [['touchstart',280],['touchend',65]]) {
      const e=new Event(type,{bubbles:true});
      const touches=[{clientX:x,clientY:228}];
      Object.assign(e,{touches,changedTouches:touches});
      body.dispatchEvent(e);
    }
    return S.practice.open;
  });
  await page.evaluate(async()=>{
    const qs=await fetchQuestions([1285,1293],[47,47]);
    localStorage.setItem('sg_last_round_rate','73');
    startPractice(qs,'未答练习','公务员·行测','new');
  });
  assert.equal(await swipe(),true);
  assert.equal(await page.evaluate(()=>S.practice.idx),1);
  assert.equal(await swipe(),true,'末题左滑不能清除续答或结算');
  assert.equal(await page.evaluate(()=>loadSession()?.idx),1);
  await press('finish-practice');
  assert.match(await page.innerText('#sheet'),/2 题未作答/);
  assert.equal(await page.locator('#toast.show').count(),0,'最后一题的提示不能盖住保存按钮');
  await page.evaluate(()=>{toast('请检查可用空间');requestFinishPractice()});
  assert.equal(await page.locator('#toast.show').innerText(),'请检查可用空间','保留需要处理的错误提示');
  await press('close-sheet');
  assert.equal(await page.evaluate(()=>S.practice.open),true);
  await press('finish-practice');await press('finish-save');
  assert.match(await page.locator('#toast.show').innerText(),/已保存/);
  await page.locator('.hero-btn').click();
  await page.waitForFunction(()=>S.practice.open);
  assert.equal(await page.locator('#toast.show').count(),0,'重新进入后隐藏上次退出的提示');
  await page.locator('#p-close').click();
  await boot();
  await page.locator('.hero-btn').click();
  await page.waitForFunction(()=>S.practice.open&&S.practice.idx===1);
  await press('finish-practice');await press('finish-confirm');
  await page.waitForFunction(()=>!S.practice.open && !$('#sheet').hidden);
  const zero=await page.evaluate(()=>[$('#sheet').innerText,localStorage.getItem('sg_last_round_rate'),loadSession()]);
  assert.match(zero[0],/未作答/);assert.doesNotMatch(zero[0],/全对|0%/);
  assert.deepEqual(zero.slice(1),['73',null]);
  await page.evaluate(async()=>{
    closeSheet();const qs=await fetchQuestions([12366388]);startPractice(qs,'公文写作',qs[0].subject,'new');
  });
  const draft='一、这是存档测试的未批改作答。\n二、离开时应保留。';
  await page.fill('#grade-input',draft);
  await page.locator('#p-flag-btn').click();
  assert.equal(await page.inputValue('#grade-input'),draft,'标记不能清空当前作答');
  assert.equal(await swipe(),true);
  await press('finish-practice');
  const refused=await page.evaluate(async()=>{
    const set=Storage.prototype.setItem;
    try{
      Storage.prototype.setItem=function(key,v){
        if(key==='sg_writing_drafts_v1')throw new DOMException('无可用空间','QuotaExceededError');
        return set.call(this,key,v);
      };
      await finishPractice();
      return S.practice.open && !!$('#grade-input').value;
    }finally{Storage.prototype.setItem=set}
  });
  assert.equal(refused,true,'草稿落盘失败时保留现场');
  await page.evaluate(()=>closeSheet());
  await press('finish-practice');await press('finish-confirm');
  await page.waitForFunction(()=>!S.practice.open && $('#sheet').innerText.includes('草稿'));
  assert.doesNotMatch(await page.innerText('#sheet'),/全对|0%/);
  const recovered=await page.evaluate(async()=>{
    const b=await import('/backup.js'),store=window.__LOCAL_STORE__;
    const payload=await b.buildPayload(store,{includeKeys:false});
    localStorage.removeItem('sg_writing_drafts_v1');
    await b.applyImport(store,payload,'replace');
    return [JSON.parse(localStorage.getItem('sg_writing_drafts_v1')).answers[0].text,(await store.getAll('records')).length];
  });
  assert.deepEqual(recovered,[draft,0]);
  await boot();
  await page.locator('[data-tab=review]').click();
  await press('resume-writing');
  await page.waitForSelector('#grade-input');
  assert.equal(await page.inputValue('#grade-input'),draft);
  await page.evaluate(async()=>{
    leavePractice();go('library');
    const qs=await fetchQuestions([1285,1293],[47,47]);
    startPractice(qs,'只答一题','公务员·行测','new');
    S.practice.selected=3;await confirmAnswer();moveToQuestion(1);
  });
  await press('finish-practice');await press('finish-confirm');
  await page.waitForFunction(()=>$('#sheet').innerText.includes('本轮完成'));
  assert.doesNotMatch(await page.innerText('#sheet'),/这一轮全对/);
  await press('finish-home');
  assert.equal(await page.evaluate(()=>S.tab),'home');
  console.log('✓ 末题不越界、取消、保存退出、空白卷、未批改作答、容量不足、草稿备份恢复');
});
