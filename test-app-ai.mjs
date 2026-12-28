import assert from 'node:assert/strict';
import { withApp } from './tools/tests/with-app.mjs';

// 使用真实打包页面和题库，只替换模型请求，口令不离开测试上下文。
await withApp(async ({ page }) => {
  const checks = await page.evaluate(async () => {
    const checks = [];
    const ok = (value, message) => {
      if (!value) throw Error(message);
      checks.push(message);
    };
    const objective = await fetchQuestions([37303,1993864], [397,76572]);
    const written = await fetchQuestions([19301938,19301915],[9100011,9100011]);
    const P = S.practice;
    const old = window.__LOCAL_API_PROMISE__;
    const real = await old;
    const requests = [];
    const wait = async n => {
      for (let i=0; i<150 && requests.length<=n; i++) await new Promise(r=>setTimeout(r,10));
      if (!requests[n]) throw Error('等待请求超时 ' + n);
      return requests[n];
    };
    window.__LOCAL_API_PROMISE__ = Promise.resolve((url, opts) => {
      if (!/^\/api\/ai\/(explain|grade|chat)$/.test(url)) return real(url, opts);
      return new Promise((resolve,reject)=>requests.push({url, signal:opts.signal, body:JSON.parse(opts.body), resolve,reject}));
    });
    function begin() {
      startPractice(objective,'讲题测试','公务员·行测');
      for (let i=0;i<2;i++) P.answers[i]={confirmed:true,selected:0,feedback:{ok:true,selected:[0],answer:[0]}};
      loadAnswerState();
      renderPractice();
    }
    try {
      begin();
      const a = aiExplain(); const first = await wait(0);
      ok(first.body.questionId===37303 && first.body.paperId===397 && first.body.selected===0, '讲题带题号、试卷和选项 A');
      moveToQuestion(1);
      const b = aiExplain(); const second = await wait(1);
      first.resolve({content:'第一题讲解'}); await a;
      ok(P.answers[0].ai==='第一题讲解' && !P.ai && P.aiLoading && !$('#p-body').textContent.includes('第一题讲解'), '早返回只写原题，不解除下一题占用');
      moveToQuestion(0); moveToQuestion(1);
      ok(P.aiLoading, '切回仍在请求中的题');
      second.resolve({content:'第二题讲解',cached:true}); await b;
      ok(P.ai==='第二题讲解' && P.aiCached && !P.aiLoading, '第二题独立完成');
      moveToQuestion(0);
      ok(P.ai==='第一题讲解' && !P.aiCached, '回退可见原题讲解');
      $('#ai-chat-input').value='原题追问';
      const c = sendAiFollowup(); const third = await wait(2);
      $('#ai-chat-input').value='下一条草稿';
      await sendAiFollowup();
      ok(requests.length===3, '等待期间防止重复追问');
      moveToQuestion(1);
      $('#ai-chat-input').value='另题追问';
      const d=sendAiFollowup(); const fourth=await wait(3);
      fourth.resolve({content:'另题回复'}); await d;
      third.resolve({content:'原题回复'}); await c;
      ok(P.aiChat.length===2 && P.aiChat[1].content==='另题回复' && P.answers[0].chat[1].content==='原题回复', '不同题追问逆序返回');
      moveToQuestion(0);
      ok($('#ai-chat-input').value==='下一条草稿','追问草稿保留');
      const e = sendAiFollowup(); const fifth=await wait(4);
      ok(fifth.body.messages.length===3 && fifth.body.messages[1].content==='原题回复','第二轮只携带原题对话');
      fifth.reject(Error('模拟超时')); await e;
      ok(!P.aiLoading && P.aiChat.at(-1).content.includes('模拟超时'), '失败解除占用');
      const f=aiExplain(); const sixth=await wait(5);
      $('#p-close').click();
      ok(sixth.signal.aborted && !P.open, '退出取消旧请求');
      begin();
      const g=aiExplain(); const seventh=await wait(6);
      seventh.resolve({content:'新练习'}); await g;
      sixth.resolve({content:'迟到旧解析'}); await f;
      ok(P.ai==='新练习' && loadSession().answers[0].ai==='新练习','同题重开不被旧解析覆盖');
      const answer = '提出解决方案并结合案例说明具体落实方法。'.repeat(31);
      startPractice(written,'申论测试','公务员·申论');
      S.graderSkill = {name:'offline'};
      $('#grade-input').value = answer;
      const h = aiGrade(); const eighth=await wait(7);
      moveToQuestion(1);
      ok(!P.gradeLoading && eighth.body.paperId===9100011, '批改不阻挡下一题');
      $('#grade-input').value='另一份作答，独立保存。';
      eighth.resolve({result:'【评分】10/15\n第一题点评',fullScore:15}); await h;
      ok(!P.answers[1]?.grade && P.answers[0].grade.score==='10/15' && $('#grade-input').value==='另一份作答，独立保存。','批改回写原题，下一份草稿保留');
      const saved = await real('/api/essays?limit=10');
      ok(saved.total===1 && saved.list[0].answer===answer && saved.list[0].paperId===9100011, '批改历史原文完整');
      const k = aiGrade(); const ninth=await wait(8);
      $('#grade-input').value='这是一份已经修改过的长作答，继续编辑。';
      ninth.resolve({result:'失效点评'}); await k;
      ok(!P.answers[1].grade && $('#grade-input').value.includes('修改过') && !P.gradeLoading, '批改中编辑不覆盖草稿');
      const m = aiGrade(); const tenth=await wait(9);
      $('#p-close').click();
      begin();
      tenth.resolve({result:'退出后迟到的批改'}); await m;
      ok((await real('/api/essays?limit=10')).total===1 && !P.answers[0].grade,'取消和失效的批改不追加历史');
    } finally { window.__LOCAL_API_PROMISE__=old; }
    return checks;
  });
  assert.equal(checks.length,17);
  console.log('✓',checks.length,checks.join('、'));
});


await withApp(async ({ page }) => {
  const log = await page.evaluate(async () => {
    const { createAiApi }=await import('./ai-local.js');
    const calls=[];
    const raw={get(sql,...args){return JSON.parse(window.NativeDB.get(sql,JSON.stringify(args)));}};
    const ai=await createAiApi({
      request: async (_url,opts)=>{
        const prompt=JSON.parse(opts.body).messages.at(-1).content;
        calls.push(prompt);
        return {ok:true,json:async()=>({choices:[{message:{content:'模拟讲解'+calls.length}}]})};
      },
      tiku:raw,query:null,
    });
    const agent=(await ai.agents()).find(x=>x.role==='xingce-explainer');
    const saved=await ai.updateAgent(agent.id,{api_key:'test-only',model:'offline',base_url:'https://offline.invalid/v1',role:'do-not-assign'});
    if(saved.agent?.api_key || !saved.agent?.api_key_masked || saved.agent?.role!==agent.role)throw Error('配置回执错误');
    const changed=await ai.updateAgent(agent.id,{base_url:'https://other.invalid/v1'});
    if(!changed.error?.includes('重新填写'))throw Error('错误地沿用了其他站点的密钥');
    const original=Storage.prototype.setItem;
    try {
      Storage.prototype.setItem=()=>{throw Error('full')};
      let rejected=false;
      try {await ai.updateAgent(agent.id,{model:'not-written'});}catch(e){rejected=e.message.includes('保存失败');}
      if(!rejected)throw Error('写入失败不能提示成功');
    } finally {Storage.prototype.setItem=original;}
    const check=await ai.getAgent(agent.id);
    if(check.model!=='offline'||check.base_url!=='https://offline.invalid/v1')throw Error('原配置应保留');

    const q={questionId:2056968,paperId:84414,selected:0,correct:false};
    const first=await ai.explain(q);
    const second=await ai.explain(q);
    const third=await ai.explain({...q,paperId:77578});
    const fourth=await ai.explain({...q,selected:null});
    const missing=await ai.explain({...q,paperId:397});
    const cancel=new AbortController();
    cancel.abort();
    await ai.explain({...q,selected:2,signal:cancel.signal});
    return {first:first.content,second:second.cached,third:third.content,fourth:fourth.content,
      a:calls[0]?.includes('我的作答：A'),m:!!missing.error,n:calls.length};
  });
  assert.deepEqual(log,{first:'模拟讲解1',second:true,third:'模拟讲解2',fourth:'模拟讲解3',a:true,m:true,n:3});
  console.log('✓ 同题多卷缓存隔离、未作答与 A、试卷不符、预先取消');
});
