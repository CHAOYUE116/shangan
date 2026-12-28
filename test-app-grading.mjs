import assert from 'node:assert/strict';
import { withApp } from './tools/tests/with-app.mjs';
import { checkAnswer,questionKind } from './public/lib/grading.js';

await withApp(async ({db,page})=>{
  const rows=db.prepare("SELECT * FROM questions WHERE type=5 AND q_bad=0 AND questionType='判断题' AND answer='A' AND answerIndex=1").all();
  for(const q of rows) {
    assert.equal(checkAnswer(q,0).ok,true);
    assert.equal(checkAnswer(q,1).ok,false);
    assert.equal(questionKind(q),'judge');
  }
  console.log('✓ 判定字母 A 与值 1 相冲突的判断题',rows.length);
  const result=await page.evaluate(async()=>{
    const [essay,bad,variable,judge,normal]=await fetchQuestions([12366388,1993864,7935,41176890,3837275]);
    const p=S.practice;
    const stop=()=>{p.open=false;clearInterval(p.timer);clearSession()};
    startPractice([essay],'主观题',essay.subject);
    const essayBox=!!document.querySelector('#grade-input') && !document.querySelector('[data-opt]');
    stop();
    startPractice([variable],'不定项',variable.subject);
    const kind=document.querySelector('.q-meta')?.textContent||'';
    const variableOK=isMultiOf(variable)&&kind.includes('不定项')&&!kind.includes('判断题');
    stop();
    const t=window.__LOCAL_STORE__;
    const before=(await t.getAll('records')).length;
    const rev=localStorage.getItem('sg_review_v1');
    startPractice([bad],'判分异常',bad.subject);
    p.selected=[0,1];
    await confirmAnswer();
    const noGrade=p.confirmed&&p.feedback.ok===null&&document.querySelector('.fb-title').textContent.includes('无法判分');
    const skipped=(await t.getAll('records')).length===before&&rev===localStorage.getItem('sg_review_v1')&&!p.results.length;
    stop();
    startPractice([judge,normal,essay,bad],'混合测试',normal.subject,'exam');
    p.exam=true;p.selected=0;p.answers={0:{selected:0},3:{selected:[0,1]}};
    await submitExam();
    const h=loadExamHistory().at(-1);
    const mixed=h.total===2&&h.right===1&&h.unscored===2&&p.lastWrongIds.length===1;
    const saved=(await t.getAll('records')).length===before+1;
    const diag=buildDiagReport(p,60);
    const diagOK=diag.total===2&&diag.right===1;
    reviewFilter='all';
    const html=renderExamResult();
    const review=!html.includes('NaN%')&&html.includes('不计分')&&html.includes('待批改');
    return {essayBox,variableOK,noGrade,skipped,mixed,saved,diagOK,review};
  });
  for(const [k,v] of Object.entries(result))assert.equal(v,true,k);
  console.log('✓ 主观题、多选、无法判分、错题队列、计分、测评和能力训练隔离');
});
