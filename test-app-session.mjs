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
