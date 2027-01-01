import assert from 'node:assert/strict';
import { withApp } from './tools/tests/with-app.mjs';
import { selectedIndices,remainingSeconds,settleTime,restoreExamItems } from './public/lib/practice-state.js';

assert.deepEqual(selectedIndices(0),[0]);
assert.deepEqual(selectedIndices([1,0,1,null]),[1,0]);
assert.deepEqual(selectedIndices([]),[]);
assert.deepEqual(selectedIndices(-1),[]);
assert.equal(remainingSeconds({deadline:10000},1460),9);
const p={idx:0,exam:true,deadline:15000,qStart:1000,open:true};
settleTime(p,13500,true);
p.idx=1;
settleTime(p,20000);
assert.deepEqual(p.qCost,{0:12500,1:0});
assert.equal(p.remaining,0);
const legacy=restoreExamItems({items:[{id:1,sel:null},{id:2,sel:null,ans:-1},{id:3,sel:0,ans:1,cost:20}],flagged:[2]},
  [null,{id:2,type:2},{id:3,type:1}],q=>q.type===2);
assert.equal(legacy.missing,1);
assert.equal(legacy.items[0].a.lost,true);
assert.deepEqual(legacy.items[1].a.selected,[0]);
assert.deepEqual(legacy.costs,[0,20]);
assert.deepEqual(legacy.flagged,[1]);
console.log('✓ 旧版单值、旧档缺失、多选空值、前后台计时');

await withApp(async({page})=>{
  const data=await page.evaluate(async()=>{
    const qs=await fetchQuestions([37303,3837275],[397,127787]);
    startPractice(qs,'计时回归','公务员·行测','exam');
    const p=S.practice;
    p.exam=true;p.flagged={0:true};p.paperYear=2023;p.paperRegion='山东';
    p.remaining=p.limitSec=120;p.deadline=Date.now()+120000;
    const deadline=p.deadline;
    renderPractice();
    const pick=i=>document.querySelector('[data-opt="'+i+'"]').click();
    pick(0);pick(0);openAnswerCard();
    const empty=!document.querySelector('[data-jump="0"]').classList.contains('done');
    closeSheet();pick(0);pick(1);openAnswerCard();
    p.qStart=Date.now()-12500;
    document.querySelector('[data-jump="1"]').click();
    const firstCost=p.qCost[0];
    pick(0);
    document.querySelector('#p-close').click();
    const saved=loadSession();
    await resumeSession();
    const restored=p.open&&p.idx===1&&p.qCost[0]===firstCost&&p.flagged[0]&&p.deadline===deadline&&p.paperYear===2023&&p.paperRegion==='山东';
    const q2Cost=p.qCost[1];
    const savedSel=saved.answers[0].selected;
    const set=Storage.prototype.setItem;
    try {
      Storage.prototype.setItem=function(k,v){if(k===EXAM_HIST_KEY)throw new Error('模拟空间不足');return set.call(this,k,v)};
      await submitExam();
    }finally{Storage.prototype.setItem=set}
    const retry=p.open&&!examSubmitting&&loadSession()?.ids?.length===2;
    await submitExam();
    const hist=loadExamHistory().at(-1);
    await openHistDetail(hist.ts);
    reviewFilter='all';
    const html=renderExamResult();
    const result=S.examResult;
    return {empty,restored,retry,firstCost,q2Cost,savedSel,score:result.right,archive:[hist.items[0].sel,hist.items[0].ans],
      review:[result.items[0].a.selected,result.items[0].a.feedback.correct],flagged:result.flagged,buttons:(html.match(/你的选择/g)||[]).length};
  });
  assert.ok(data.empty&&data.restored&&data.retry&&data.firstCost>=12500&&data.firstCost<15500&&data.q2Cost<10000,JSON.stringify(data));
  assert.deepEqual(data.savedSel,[0,1]);
  assert.deepEqual(data.archive,[[0,1],[0,1]]);
  assert.deepEqual(data.review,data.archive);
  assert.deepEqual(data.flagged,[0]);
  assert.equal(data.score,2);
  assert.equal(data.buttons,3);
  console.log('✓ 题 37303 多选、跳转、标记、限时续答、存储不足重试和历史渲染',data.firstCost,data.q2Cost);
  const expired=await page.evaluate(async()=>{
    const p=S.practice;
    const before=loadExamHistory().length;
    const qs=await fetchQuestions([3837275]);
    startPractice(qs,'后台到期测试','公务员·行测','exam');
    p.exam=true;p.limitSec=p.remaining=30;p.deadline=Date.now()+30000;
    Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
    const paused=p.qStart===0;
    p.deadline=Date.now()-1;
    delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
    for(let i=0;i<80&&(p.open||examSubmitting);i++)await new Promise(r=>setTimeout(r,25));
    return {paused,added:loadExamHistory().length-before,closed:!p.open&&!examSubmitting};
  });
  assert.deepEqual(expired,{paused:true,added:1,closed:true});
  console.log('✓ 后台超过截止时间，回到前台只交卷一次');
});

// 打开题目看笔记、搜索或重做时，原练习可能是限时模考，必须保留完整的原始断点。
await withApp(async({page,boot})=>{
  const baseline=await page.evaluate(async()=>{
    const qs=await fetchQuestions([37303,3837275],[397,127787]);
    startPractice(qs,'暂停的模考','公务员·行测','exam');
    const p=S.practice;
    p.exam=true;p.remaining=p.limitSec=900;p.deadline=Date.now()+900000;
    p.flagged={0:true};p.selected=[0,1];
    moveToQuestion(1);
    p.selected=0;
    document.querySelector('#p-close').click();
    const raw=localStorage.getItem('sg_session_v1');
    await openQuestionById(37303,'搜索结果',397);
    const opened=p.open && p.qs.length===1;
    window.dispatchEvent(new Event('pagehide'));
    handleAndroidBack();
    go('home');
    return {raw,opened,after:localStorage.getItem('sg_session_v1'),title:document.querySelector('[data-act="resume-session"]')?.innerText};
  });
  assert.ok(baseline.opened);
  assert.equal(baseline.after,baseline.raw,'浏览单题后不能替换模考断点');
  assert.match(baseline.title,/继续考试[\s\S]*第 2 \/ 2 题/);
  await boot();
  const restored=await page.evaluate(async()=>{
    await resumeSession();
    const p=S.practice;
    const info={exam:p.exam,ids:p.qs.map(q=>q.id),index:p.idx,first:p.answers[0].selected,second:p.selected,
      flag:p.flagged[0],deadline:p.deadline,remaining:p.remaining};
    document.querySelector('#p-close').click();
    return info;
  });
  assert.ok(restored.exam&&restored.flag&&restored.remaining>0&&restored.remaining<=900);
  assert.deepEqual(restored.ids,[37303,3837275]);
  assert.equal(restored.index,1);
  assert.deepEqual(restored.first,[0,1]);
  assert.equal(restored.second,0);
  assert.equal(restored.deadline,JSON.parse(baseline.raw).deadline);
  console.log('✓ 查题后返回、进后台、重启，模考答题位置、选项、待定和截止时间不变');

  const draft=await page.evaluate(async()=>{
    const main=localStorage.getItem(SESSION_KEY);
    const last=localStorage.getItem('sg_last');
    await openQuestionById(12366388,'笔记');
    const box=document.querySelector('#grade-input');
    if(!box)throw Error('主观题没有出现答题框');
    box.value='单题练习里还没交的主观题。';
    const set=Storage.prototype.setItem;
    let stayed;
    try {
      Storage.prototype.setItem=function(k,v){
        if(k===LOOKUP_KEY)throw new DOMException('模拟空间不足','QuotaExceededError');
        return set.call(this,k,v);
      };
      document.querySelector('#p-close').click();
      stayed=S.practice.open&&box.value==='单题练习里还没交的主观题。';
    }finally{Storage.prototype.setItem=set}
    window.dispatchEvent(new Event('pagehide'));
    const retained=loadSession(LOOKUP_KEY)?.answers?.[0]?.text;
    handleAndroidBack();
    const saved=localStorage.getItem(LOOKUP_KEY);
    await openQuestionById(37303,'搜索结果',397);
    document.querySelector('#p-close').click();
    const previewOK=localStorage.getItem(LOOKUP_KEY)===saved;
    const bk=await import('/backup.js');
    const payload=await bk.buildPayload(window.__LOCAL_STORE__,{includeKeys:false});
    const contains=payload.data.prefs[SESSION_KEY]===main&&payload.data.prefs[LOOKUP_KEY]===saved;
    localStorage.removeItem(LOOKUP_KEY);
    await bk.applyImport(window.__LOCAL_STORE__,payload,'replace');
    const restored=localStorage.getItem(LOOKUP_KEY)===saved;
    await bk.undoLastImport(window.__LOCAL_STORE__);
    const undo=!localStorage.getItem(LOOKUP_KEY)&&localStorage.getItem(SESSION_KEY)===main;
    localStorage.setItem(LOOKUP_KEY,saved);
    go('home');
    return {stayed,retained,previewOK,contains,restored,undo,unchanged:localStorage.getItem(SESSION_KEY)===main&&localStorage.getItem('sg_last')===last};
  });
  assert.deepEqual(draft,{stayed:true,retained:'单题练习里还没交的主观题。',previewOK:true,contains:true,restored:true,undo:true,unchanged:true});
  await boot();
  for(const width of [320,390,768]){
    await page.setViewportSize({width,height:800});
    const fit=await page.evaluate(()=>{
      go('home');
      const main=document.querySelector('[data-act="resume-session"]')?.getBoundingClientRect();
      const onlyExam=!document.querySelector('[data-act="resume-lookup"]');
      go('review');
      const single=document.querySelector('[data-act="resume-lookup"]')?.getBoundingClientRect();
      const tabs=document.querySelector('[data-review-tab="wrong"]')?.getBoundingClientRect();
      return !!(main&&onlyExam&&single&&tabs&&main.right<=innerWidth&&single.bottom<=tabs.top&&
        single.width>180&&single.right<=innerWidth&&document.documentElement.scrollWidth<=innerWidth);
    });
    assert.ok(fit,'两个续答入口应独立显示 '+width);
  }
  await page.locator('[data-act="resume-lookup"]').click();
  await page.locator('#grade-input').waitFor({state:'visible'});
  assert.equal(await page.locator('#grade-input').inputValue(),'单题练习里还没交的主观题。');
  const cleared=await page.evaluate(async()=>{
    const main=localStorage.getItem(SESSION_KEY);
    await finishPractice();
    closeSheet();
    return !localStorage.getItem(LOOKUP_KEY)&&localStorage.getItem(SESSION_KEY)===main;
  });
  assert.ok(cleared);
  console.log('✓ 主观题草稿独立续答、浏览其他题、空间不足保护、备份恢复及撤销、完成单题后保留模考');

  const quick=await page.evaluate(async()=>{
    const main=localStorage.getItem(SESSION_KEY);
    S.settings.instant=false;
    await openQuestionById(3837275,undefined,127787);
    document.querySelector('[data-opt="0"]').click();
    document.querySelector('#p-close').click();
    const savedZero=loadSession(LOOKUP_KEY)?.answers?.[0]?.selected===0;
    await resumeSession(LOOKUP_KEY);
    const resumed=S.practice.selected===0&&S.practice.idx===0;
    // 本题正确选项是 A。换选 B，才能实际走到错题再练入口。
    document.querySelector('[data-opt="1"]').click();
    await confirmAnswer();
    await finishPractice();
    const retry=document.querySelector('[data-act="retry-wrong"]');
    if(retry){
      retry.click();
      for(let i=0;i<100&&!S.practice.open;i++)await new Promise(r=>setTimeout(r,20));
      if(!S.practice.open||S.practice.kind!=='lookup')throw Error('单题再次重做错误占用常规练习');
      handleAndroidBack();
    }
    const preserved=localStorage.getItem(SESSION_KEY)===main;
    closeSheet();
    const one=await fetchQuestions([37303],[397]);
    startPractice(one,'只剩一题的正式练习',one[0].subject,'review');
    document.querySelector('#p-flag-btn').click();
    handleAndroidBack();
    const normal=localStorage.getItem(SESSION_KEY);
    await openQuestionById(3837275,'搜索结果',127787);
    handleAndroidBack();
    await resumeSession();
    return {savedZero,resumed,preserved,retry:!!retry,normalSingle:normal!==main&&S.practice.kind==='review'&&
      S.practice.qs[0]?.id===37303&&!!S.practice.flagged[0]};
  });
  assert.deepEqual(quick,{savedZero:true,resumed:true,preserved:true,retry:true,normalSingle:true});
  console.log('✓ 选项 A 的零值、再次重做和只有一道题的正式练习均正确恢复');
});
