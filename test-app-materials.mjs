import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';
import {displayText} from './public/lib/material-reader.js';

const ref='[materialid]130[/materialid]';
assert.equal(displayText('根据材料'+ref+'<b>、材料</b>'+ref+'作答'),'根据材料作答');
assert.equal(displayText('给定资料'+ref+'<span style="color:#595959"><b>-</b></span>'+ref+'。'),'给定资料。');
assert.equal(displayText('按材料'+ref+'撰写科普宣传材料——20分'),'按材料撰写科普宣传材料——20分');

// 按题号和卷号读取，不能把另一张试卷上的同号题当作本题的材料。
await withApp(async({page,db})=>{
  for (const subject of ['公务员·申论','事业编·综应']) {
    const count=await page.evaluate(async sub=>{
      let hit=0;
      for (let i=0;i<12;i++) {
        const q=await writingQuestion(sub);
        if(q?.subject===sub && q.material && !(q.groupTotal>1) && !optionsOf(q).length) hit++;
      }
      return hit;
    },subject);
    assert.equal(count,12,subject+' 应稳定取得带材料的独立主观题');
  }
  const open=async (id,paper)=>{
    await page.evaluate(async({id,paper})=>{
      const qs=await fetchQuestions([id],[paper]);
      if(qs.length!==1) throw Error('样题缺失');
      startPractice(qs,'公文写作',qs[0].subject);
    },{id,paper});
  };
  await open(4627690,161345);
  const body=page.locator('#p-body');
  assert.doesNotMatch(await body.innerText(),/materialid|305713|305717/i);
  assert.match(await body.innerText(),/根据材料，就/);
  const tabs=body.locator('[data-material-part]');
  assert.ok(await tabs.count()>1,'题目原文的材料标题可定位');
  await page.fill('#grade-input','未提交的草稿');
  await tabs.last().click();
  assert.ok(await body.locator('.q-material-body').evaluate(e=>e.scrollTop>20));
  assert.equal(await page.inputValue('#grade-input'),'未提交的草稿');
  await open(2057062,97691);
  await body.locator('.q-material.paper-source').waitFor();
  const blocks=db.prepare('SELECT * FROM materials WHERE paperId=? ORDER BY idx').all(97691);
  const same=await body.innerText();
  assert.match(same,/同卷材料/);
  assert.doesNotMatch(same,/materialid|187522/);
  assert.equal(await tabs.count(),blocks.length);
  for(const block of blocks)assert.ok(same.includes(block.text.trim().slice(0,18)));
  assert.equal(await tabs.last().innerText(),'材料4','不把原卷的材料4按顺序改成材料3');
  await open(2757154,101771);
  const missing=body.locator('[data-material-missing]');
  await missing.waitFor();
  assert.doesNotMatch(await body.innerText(),/materialid|271139/);
  await missing.locator('[data-act=material-next]').click();
  await page.waitForFunction(()=>S.practice.idx===1);
  const out=await page.evaluate(async()=>[S.practice.qs[0].id,currentQ().id!==2757154,!!currentQ().material,
    (await window.__LOCAL_STORE__.getAll('records')).length]);
  assert.deepEqual(out,[2757154,true,true,0]);
  const stale=await page.evaluate(async()=>{
    const qs=await fetchQuestions([2757154,1285],[101771,47]);
    const call=window.__LOCAL_API_PROMISE__, real=await call;
    let release;
    window.__LOCAL_API_PROMISE__=Promise.resolve((path,opt)=>path.startsWith('/api/materials?')?new Promise(r=>release=r):real(path,opt));
    try {
      startPractice([{...qs[0],paperId:76543210},qs[1]],'测试','事业编·综应');
      await new Promise(r=>setTimeout(r,30));
      if(!release)throw Error('没有发起同卷查询');
      moveToQuestion(1);release([{title:'材料1',text:'不能覆盖下一题'}]);
      await new Promise(r=>setTimeout(r,30));
      return currentQ().id===1285&&!$('#p-body').innerText.includes('不能覆盖下一题');
    } finally {window.__LOCAL_API_PROMISE__=call}
  });
  assert.ok(stale);
  console.log('✓ 原题分段、同卷资料、缺失换题、保留草稿、迟到响应不串题');
});

