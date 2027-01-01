// 只用合成题和临时浏览器。CI 与正式素材检查运行同一套界面回归。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withFixture} from './tools/tests/fixture.mjs';
import {withApp} from './tools/tests/with-app.mjs';

const widths=[320,360,390,412];
const viewport=(page,width)=>page.setViewportSize({width,height:width===320?640:844});
const screen=(fn)=>withFixture(fixture=>withApp(fn,fixture));

test('备考档案切换科目时保留输入，取消不落盘，重启不重置',async()=>{
  await screen(async({page,boot})=>{
    const initial=await page.evaluate(()=>{
      S._draft=null;openProfile();
      return localStorage.getItem('sg_profile');
    });
    await page.locator('#pf-name').fill('未保存的计划');
    await page.locator('[data-profile-exam="三支一扶"]').click();
    await page.locator('#sheet .sheet-close').click();
    assert.equal(await page.evaluate(()=>localStorage.getItem('sg_profile')),initial);
    await page.evaluate(()=>{S._draft=null;openProfile()});
    assert.equal(await page.locator('#pf-province option').count(),32);
    await page.locator('#pf-name').fill('本地考试计划');
    await page.locator('#pf-date').fill('2027-07-08');
    await page.locator('#pf-province').selectOption('广西');
    await page.locator('[data-profile-exclude="公务员·申论"]').click();
    await page.locator('[data-profile-exam="事业编"]').click();
    await page.locator('[data-profile-goal="30"]').click();
    assert.equal(await page.locator('[data-profile-scheme].active').getAttribute('data-profile-scheme'),'事业编·联考A类');
    assert.equal(await page.locator('#pf-name').inputValue(),'本地考试计划');
    assert.equal(await page.locator('#pf-date').inputValue(),'2027-07-08');
    await page.locator('[data-act=profile-save]').click();
    await boot();
    const p=await page.evaluate(()=>({name:S.profile.examName,date:S.profile.examDate,province:S.profile.province,
      goal:S.profile.dailyGoal,excluded:S.profile.excluded,subjects:schemeSubjects().map(v=>v.subject),quota:quotaFor(10,true)}));
    assert.deepEqual(p,{name:'本地考试计划',date:'2027-07-08',province:'广西',goal:30,excluded:[],
      subjects:['事业编·职测','事业编·综应'],quota:[{subject:'事业编·职测',n:10}]});
    await page.evaluate(()=>{S._draft=null;openProfile()});
    await page.locator('#pf-date').fill('');
    await page.locator('[data-profile-goal="15"]').click();
    await page.locator('[data-act=profile-save]').click();
    assert.deepEqual(await page.evaluate(()=>[S.profile.examDate,daysLeft(),examDateStatus()]),['',0,'设置考试日期']);
    const before=await page.evaluate(()=>{
      const old=JSON.stringify({...S.profile,examType:'三支一扶',scheme:'公务员·国考',examDate:'2026-11-29',extra:'旧版本字段'});
      localStorage.setItem('sg_profile',old);
      return old;
    });
    await boot();
    assert.equal(await page.evaluate(()=>localStorage.getItem('sg_profile')),before);
    assert.equal(await page.evaluate(()=>currentScheme().name),'三支一扶·综合知识');
    assert.equal(await page.evaluate(()=>S.profile.examDate),'2026-11-29');
  });
});

test('引导不预选过期考试，可留空或填入个人日期，按本地自然日计算倒计时',async()=>{
  await screen(async({page})=>{
    const cases=await page.evaluate(()=>{
      const day=new Date(2026,11,31,23,58);
      return ['2027-01-01','2026-12-31','2026-12-30','2027-02-29','','2027-13-01'].map(x=>profiles.examDays(x,day));
    });
    assert.deepEqual(cases,[1,0,-1,null,null,null]);
    for(const w of widths){
      await viewport(page,w);
      await page.evaluate(()=>{openOnboarding()});
      await page.locator('[data-ob-exam="公务员"]').click();
      await page.locator('[data-ob-next]').click();
      await page.locator('[data-ob-next]').click();
      assert.equal(await page.locator('#ob-date').inputValue(),'');
      assert.ok(await page.evaluate(()=>[...document.querySelectorAll('[data-ob-date]')].every(b=>profiles.examDays(b.dataset.obDate)>=0)));
      await page.locator('#ob-date').fill('2038-05-12');
      await page.locator('[data-ob-goal="50"]').click();
      assert.equal(await page.locator('#ob-date').inputValue(),'2038-05-12');
      assert.ok(await page.evaluate(()=>$('.ob-body').scrollWidth<=$('.ob-body').clientWidth+1));
    }
    await page.locator('[data-ob-next]').click();
    await page.locator('[data-ob-ai-skip]').click();
    await page.locator('[data-ob-finish-skip]').click();
    assert.deepEqual(await page.evaluate(()=>[S.profile.examDate,S.profile.dailyGoal]),['2038-05-12',50]);
  });
});

test('切换 AI 服务商清空未提交的密钥，引导结束后只保存备考档案',async()=>{
  await screen(async({page})=>{
    const sample='example-only-credential';
    await page.evaluate(()=>{
      const original=window.__LOCAL_API_PROMISE__;
      window.__LOCAL_API_PROMISE__=original.then(api=>async(url,opts)=>
        url.startsWith('/api/ai/agents/') && url.endsWith('/test') ? {ok:true,content:'模拟回复'} : api(url,opts));
      openOnboarding(); S.ob.step=3; renderOnboarding();
    });
    await page.locator('#ob-ai-key').fill(sample);
    await page.locator('[data-ob-gw="1"]').click();
    assert.equal(await page.locator('#ob-ai-key').inputValue(),'');
    await page.locator('[data-ob-gw="0"]').click();
    await page.locator('#ob-ai-key').fill(sample);
    await page.locator('[data-ob-ai-next]').click();
    await page.locator('[data-ob-finish-skip]').click();
    const check=await page.evaluate(async sample=>{
      const b=await import('/backup.js');
      const normal=await b.selectedPayload(window.__LOCAL_STORE__);
      const migration=await b.selectedPayload(window.__LOCAL_STORE__,{includeKeys:true});
      return [!localStorage.getItem('sg_profile').includes(sample),!JSON.stringify(normal).includes(sample),
        migration.data.agents.some(a=>a.api_key===sample),!JSON.stringify(migration.data.prefs).includes(sample)];
    },sample);
    assert.deepEqual(check,[true,true,true,true]);
    await page.evaluate(()=>{openAiOnboard();S.aiOb.step=1;renderAiOnboard()});
    await page.locator('#ai-ob-key').fill(sample);
    await page.locator('[data-ai-ob-gw="1"]').click();
    assert.equal(await page.locator('#ai-ob-key').inputValue(),'');
    await page.locator('#ai-ob-key').fill(sample);
    await page.locator('#ai-ob-base').fill('https://example.invalid');
    assert.equal(await page.locator('#ai-ob-key').inputValue(),'');
    await page.evaluate(()=>{
      S.aiOb=null;$('#onboard').hidden=true;
      S.agents=[{id:1,name:'模拟',base_url:AI_GATEWAYS[0].url}];
      editAgent(1);
    });
    await page.locator('#ai-key').fill(sample);
    await page.locator('#ai-base-preset').selectOption({index:2});
    assert.equal(await page.locator('#ai-key').inputValue(),'');
    await page.locator('#ai-key').fill(sample);
    await page.locator('#ai-base').fill('https://another.invalid');
    assert.equal(await page.locator('#ai-key').inputValue(),'');
  });
});

async function checkFooter(page,expected) {
  // 等待进场位移完成，再读取稳定的可点击范围，保留对越界和重叠的检查。
  await page.locator('#practice').evaluate(async panel=>{
    await Promise.all(panel.getAnimations().map(animation=>animation.finished));
  });
  const result=await page.evaluate(()=>{
    const body=document.querySelector('#p-body');
    const footer=document.querySelector('#p-actions');
    const buttons=Array.from(footer.querySelectorAll('button'));
    return {
      labels:buttons.map(b=>b.innerText.replace(/\s+/g,'')),
      contained:buttons.every((button,i)=>{
        const b=button.getBoundingClientRect();
        const prev=buttons[i-1]?.getBoundingClientRect();
        return b.height>=48 && b.width>=48 && b.left>=0 && b.right<=innerWidth+0.5 &&
          b.bottom<=innerHeight+0.5 && (!prev || b.left>=prev.right) &&
          button.scrollWidth<=button.clientWidth+1 && button.scrollHeight<=button.clientHeight+1;
      }),
      fits:body.scrollWidth<=body.clientWidth+1 &&
        body.getBoundingClientRect().bottom<=footer.getBoundingClientRect().top+0.5
    };
  });
  assert.deepEqual(result,{labels:expected,contained:true,fits:true});
}

test('首页今天的任务与本轮抽题数不同，续答、到期复习、完成目标均有入口',async()=>{
  await screen(async({page})=>{
    const profileBefore=await page.evaluate(()=>localStorage.getItem('sg_profile'));
    await page.evaluate(()=>{
      S.profile={...S.profile,examDate:'2000-01-01'};
      go('home');
    });
    await page.locator('.exam-date').click();
    assert.equal(await page.locator('#pf-date').inputValue(),'2000-01-01');
    await page.locator('#sheet .sheet-close').click();
    assert.equal(await page.evaluate(()=>localStorage.getItem('sg_profile')),profileBefore);
    const today=await page.evaluate(()=>{
      const d=new Date();
      S.profile.examDate=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
      return examDateStatus();
    });
    assert.equal(today,'今天考试');
    const states=await page.evaluate(()=>{
      const day=new Date();
      const d=[day.getFullYear(),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0')].join('-');
      function snapshot(goal,today,due) {
        S.profile.dailyGoal=goal;
        const daily=[{d,c:today,ok:Math.floor(today/2)}];
        S.stats={daily,last7:daily};
        localStorage.setItem(REVIEW_KEY,JSON.stringify(Object.fromEntries(
          Array.from({length:due},(_,i)=>[i+1,{next:1,wrong:1}]))));
        const root=document.createElement('div');
        root.innerHTML=renderHome();
        return {title:root.querySelector('.hero-h1').textContent,
          hint:root.querySelector('.hero-sub').textContent,action:root.querySelector('.hero-btn').dataset.act,
          progress:root.querySelector('[role=progressbar]').getAttribute('aria-valuenow'),
          bars:root.querySelectorAll('.home-week-bar').length, reports:root.querySelectorAll('[data-act=report]').length,
          resume:!!root.querySelector('[data-act=resume-session]')};
      }
      const states=[snapshot(20,0,0),snapshot(50,0,0),snapshot(20,17,2),snapshot(20,19,6),
        snapshot(20,21,18),snapshot(20,20,0)];
      localStorage.setItem(SESSION_KEY,JSON.stringify({ts:Date.now(),ids:[7],idx:0,title:'一题续答'}));
      states.push(snapshot(20,1,0));
      return states;
    });
    assert.match(states[0].title,/20 道新题/);
    assert.equal(states[0].bars,0);
    assert.match(states[1].title,/30 道新题/);
    assert.match(states[2].hint,/复习 2 道.*新题 1 道/);
    assert.equal(states[2].progress,'85');
    assert.match(states[3].title,/复习 1 道/);
    assert.equal(states[4].action,'review-train');
    assert.equal(states[4].progress,'100');
    assert.equal(states[5].action,'extra-practice');
    assert.ok(states[6].resume);
    assert.ok(states.every(s=>s.reports===1));
    assert.ok(states.slice(2).every(s=>s.bars===7));
  });
});

test('错题本、收藏和笔记空态可操作，题库显示的进度与所选范围一致',async()=>{
  await screen(async({page})=>{
    await viewport(page,320);
    await page.locator('[data-tab=review]').click();
    for(const tab of ['fav','notes','wrong']){
      await page.locator('[data-review-tab="'+tab+'"]').click();
      await page.locator('.empty-note').waitFor();
      assert.equal(await page.locator('[data-act=wrong-train]').count(),0);
    }
    const toggle=page.locator('[data-drop-fixed]');
    const before=await toggle.getAttribute('aria-checked');
    await toggle.click();
    await page.waitForFunction(old=>document.querySelector('[data-drop-fixed]')?.getAttribute('aria-checked')!==old,before);
    await page.locator('[data-act=review-library]').click();
    await page.locator('.library-modules .module-start').first().waitFor();
    assert.equal(await page.locator('#tabbar .active').getAttribute('data-tab'),'library');
    assert.match(await page.locator('.lib-summary').innerText(),/0\s*\/\s*18/);
    await page.locator('.lib-summary').click();
    assert.ok(await page.locator('.lib-head-sub').isVisible());
    await page.locator('[data-lib-scope=all]').click();
    await page.waitForFunction(()=>document.querySelector('[data-lib-scope=all]')?.getAttribute('aria-pressed')==='true');
    assert.match(await page.locator('.lib-summary').innerText(),/0\s*\/\s*23/);
    await page.locator('[data-lib-mode=recite]').click();
    await page.locator('.lib-head-note').waitFor();
    const caret=page.locator('[data-toggle-group]').first();
    await caret.click();
    assert.equal(await caret.getAttribute('aria-expanded'),'true');
    assert.ok(await page.locator('.library-modules .sub').count());
    assert.ok(!await page.locator('#practice').isVisible());
    await page.evaluate(()=>{
      S.review.data.wrong=['甲','甲','乙','乙'].map((chapter,i)=>({chapter,questionId:i+1,available:i>=2}));
      S.review.chapter='甲';
      S.review.tab='wrong';
      go('review');
    });
    assert.equal(await page.locator('.list-item').count(),2);
    assert.equal(await page.locator('[data-act=wrong-train]').count(),0);
    await page.locator('.empty-note [data-act=review-chap]').click();
    assert.equal(await page.locator('.list-item').count(),4);
    assert.equal(await page.locator('[data-act=wrong-train]').count(),1);
    await page.evaluate(()=>{S.review.data.wrong=S.review.data.wrong.slice(0,2);refreshView()});
    assert.equal(await page.locator('[data-act=wrong-train]').count(),0);
    assert.equal(await page.locator('.list-item').count(),2);
    assert.ok(await page.locator('.empty-note [data-act=review-library]').isVisible());
  });
});

test('深色材料、放大字号和操作栏适配窄屏，背题、主观题和考试不串状态',async()=>{
  await screen(async({page})=>{
    await page.evaluate(async()=>{
      const qs=await fetchQuestions([1,7]);
      qs[0].material='用于验证滚动的大段合成文本。'.repeat(140);
      S.settings.instant=false;
      applyTheme('dark');
      document.documentElement.dataset.fs='l';
      startPractice(qs,'测试',qs[0].subject);
    });
    const panel=page.locator('#p-body .q-material-body');
    const expand=page.locator('[data-material-toggle]');
    for (const width of widths){
      await viewport(page,width);
      await checkFooter(page,['上一题','确认答案']);
    }
    const contrast=await panel.evaluate(el=>{
      const fg=getComputedStyle(el), bg=getComputedStyle(el.parentElement);
      function lum(rgb){
        return rgb.match(/\d+/g).map(n=>n/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
          .reduce((s,c,i)=>s+c*[.2126,.7152,.0722][i],0);
      }
      return {ratio:(lum(fg.color)+.05)/(lum(bg.backgroundColor)+.05),font:parseFloat(fg.fontSize),mask:fg.maskImage};
    });
    assert.ok(contrast.ratio>=7 && contrast.font>=17 && contrast.mask==='none',JSON.stringify(contrast));
    await panel.evaluate(el=>{el.scrollTop=130});
    await page.locator('[data-opt="1"]').click();
    assert.equal(await panel.evaluate(el=>el.scrollTop),130);
    await expand.click();
    assert.equal(await expand.getAttribute('aria-expanded'),'true');
    assert.ok(await panel.evaluate(el=>el.clientHeight>=el.scrollHeight-1));
    await page.locator('#p-flag-btn').click();
    assert.equal(await expand.getAttribute('aria-expanded'),'true');
    await expand.click();
    assert.equal(await expand.getAttribute('aria-expanded'),'false');
    await viewport(page,320);
    await page.evaluate(()=>{S.practice.exam=true;renderPractice()});
    await checkFooter(page,['上一题','下一题']);
    await page.evaluate(()=>{S.practice.exam=false;S.settings.recite=true;moveToQuestion(1)});
    await page.waitForSelector('.option.correct');
    assert.equal(await page.locator('.option.missed').count(),0);
    await checkFooter(page,['上一题','收藏','笔记','完成本轮']);
    await page.evaluate(()=>{
      S.settings.recite=false;
      const q={id:89,questionType:'主观题',options:[],content:'请写下你的回答。'};
      startPractice([q],'主观题','公务员·申论');
    });
    await checkFooter(page,['上一题','参考答案','AI批改']);
  });
});

test('部分选对不算错选，统计排除本卷正确选项，反馈保持原作答',async()=>{
  await screen(async({page})=>{
    await page.evaluate(async()=>{
      const [q]=await fetchQuestions([7]);
      S.settings.instant=true;
      startPractice([q],'多选',q.subject);
    });
    await page.locator('[data-opt="0"]').click();
    assert.equal(await page.locator('[data-opt="0"]').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('.feedback').count(),0);
    await page.locator('[data-confirm]').click();
    await page.waitForFunction(()=>!!currentQ().__ref);
    assert.equal(await page.locator('.fb-title').innerText(),'漏选了 C');
    assert.equal(await page.locator('.option.correct .opt-note').innerText(),'选对');
    assert.equal(await page.locator('.option.missed .opt-note').innerText(),'漏选');
    assert.doesNotMatch(await page.locator('#p-body').innerText(),/易错项/);
    for (const width of widths) {
      await viewport(page,width);
      await checkFooter(page,['上一题','收藏','笔记','完成本轮']);
    }
    await viewport(page,320);
    await page.addStyleTag({content:'.p-actions .btn{font-size:26px}'});
    await checkFooter(page,['上一题','收藏','笔记','完成本轮']);
    await page.locator('#p-actions [data-act=fav-toggle]').click();
    await page.waitForSelector('#p-actions [data-act=fav-toggle][aria-pressed=true]');
    await checkFooter(page,['上一题','已收藏','笔记','完成本轮']);
    const result=await page.evaluate(async()=>{
      const saved=await window.__LOCAL_STORE__.getAll('records');
      const wrong=await api('/api/records/wrong?limit=20');
      const hint=answerHint(itemShape(wrong.list[0]));
      async function record(questionId,paperId,selected){
        await api('/api/records',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({questionId,paperId,selected,correct:false})});
      }
      await record(7,11,[0,1]);
      await record(4,11,[3]);
      await record(4,12,[0]);
      const stats=async (id,paper)=> (await api('/api/refstats?ids='+id+'&paperId='+paper)).q[id];
      return {selected:saved[0].selected,correct:saved[0].is_correct,hint,
        multi:await stats(7,11),first:await stats(4,11),other:await stats(4,12)};
    });
    assert.deepEqual(result.selected,[0]);
    assert.equal(result.correct,0);
    assert.match(result.hint,/漏选 C/);
    assert.deepEqual(result.multi,{n:2,wrong:2,top:1,topN:1});
    assert.equal(result.first.top,3);
    assert.equal(result.other.top,0);
    assert.equal(result.other.n,1);
  });
});

test('首页 AI 引导的迟到响应不能覆盖回顾、答题或档案，停留首页仍能配置',async()=>{
  await screen(async({page})=>{
    const states=await page.evaluate(async()=>{
      const original=window.__LOCAL_API_PROMISE__;
      const real=await original;
      const calls=[];
      try {
        localStorage.removeItem(AI_OB_KEY);
        window.__LOCAL_API_PROMISE__=Promise.resolve((url,opt)=>url==='/api/ai/agents' ?
          new Promise(resolve=>calls.push(resolve)) : real(url,opt));
        const request=maybeAiOnboard();
        await new Promise(r=>setTimeout(r,10));
        go('review');
        const sent=calls.length;
        calls.splice(0).forEach(fn=>fn([]));
        await request;
        const late=!$('#onboard').hidden;
        window.__LOCAL_API_PROMISE__=Promise.resolve(async (url,opt)=>url==='/api/ai/agents' ? [] : real(url,opt));
        if (late) return {late};
        go('home');
        sheet('<div id="settings-check">档案</div>');
        await maybeAiOnboard();
        const sheetKept=$('#onboard').hidden && !!$('#settings-check');
        closeSheet();
        S.practice.open=true;
        await maybeAiOnboard();
        const questionKept=$('#onboard').hidden;
        S.practice.open=false;
        await maybeAiOnboard();
        const available=!$('#onboard').hidden && !!$('[data-ai-ob-skip]');
        return {late,sent:sent>0,sheetKept,questionKept,available};
      } finally {
        window.__LOCAL_API_PROMISE__=original;
        localStorage.setItem(AI_OB_KEY,'skip');
      }
    });
    assert.deepEqual(states,{late:false,sent:true,sheetKept:true,questionKept:true,available:true});
  });
});
