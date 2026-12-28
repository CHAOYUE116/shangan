import assert from 'node:assert/strict';
import { withApp } from './tools/tests/with-app.mjs';

await withApp(async ({ page }) => {
  const checks = await page.evaluate(async () => {
    const passed = [];
    const check = (ok, name) => {
      if (!ok) throw new Error(name);
      passed.push(name);
    };
    const old = window.__LOCAL_API_PROMISE__;
    const real = await old;
    const mock = fn => { window.__LOCAL_API_PROMISE__ = Promise.resolve(fn); };
    const tick = () => new Promise(r => setTimeout(r, 20));
    const pending = [];
    try {
      S.lib.subject = '公务员·行测';
      openSearch();
      const input = $('#search-input');
      sheet('<div id="focus-check">输入保护</div>');
      await new Promise(resolve=>setTimeout(resolve,120));
      check(document.activeElement!==input && !!$('#focus-check'),'异步聚焦不越过弹层');
      closeSheet();
      const year = $('[data-act="search-year"][data-v="3"]');
      year.click();
      check(year.classList.contains('active') && S.search.year === '3', '空关键词年份开关');
      mock((url, opts) => url.startsWith('/api/search?')
        ? new Promise((resolve, reject) => pending.push({ url, resolve, reject })) : real(url, opts));
      input.value = '第一组';
      $('[data-act="search-scope"][data-v="subject"]').click();
      await tick();
      const params = new URL(pending[0].url, location.href).searchParams;
      check(input === $('#search-input') && params.get('subject') === S.lib.subject &&
        params.get('year') === '3' && params.get('q') === '第一组', '范围切换保留未提交输入');
      input.value = '第二组';
      year.click(); await tick();
      pending[1].resolve({list:[{id:2, content:'第二组命中'}]}); await tick();
      pending[0].resolve({list:[{id:1, content:'过期命中'}]}); await tick();
      check(S.search.list[0].id === 2 && $('#search-results').textContent.includes('第二组命中') &&
        !year.classList.contains('active'), '逆序返回只采用最后一次搜索');
      const late = runSearch(); await tick();
      go('home');
      pending[2].reject(Error('已离开')); await late;
      check(S.tab === 'home', '离开搜索页后失败回调安全');
      window.__LOCAL_API_PROMISE__ = old;

      _politics = {items:[{},{}]};
      sheet('<div id="sheet-check">保留</div>');
      await loadHome(); await tick();
      check($('[data-act="politics"] .quick-main i')?.textContent.includes('2 篇') &&
        !!$('#sheet-check'), '首页时政数据晚到不关闭弹层');
      closeSheet();
      await openAi();
      const skills = $('[data-act="skills-toggle"]');
      skills.click();
      check(!skills.classList.contains('on') && S.settings.skills === false, '技能开关立即刷新');
      skills.click();
      check(skills.classList.contains('on') && S.settings.skills, '技能开关可恢复');
      const rows = ['甲', '甲', '乙', '乙'].map((chapter, i) => ({id:i+1, chapter, content:chapter+i}));
      mock((url, opts) => url.startsWith('/api/records/wrong') ? {list:rows} : real(url, opts));
      await loadReview('wrong');
      $('[data-act="review-chap"][data-c="乙"]').click();
      check(S.review.chapter === '乙' && !$('#view').textContent.includes('甲0'), '按章节筛选错题');
      const prev = S.settings.dropFixed !== false;
      $('[data-drop-fixed]').click(); await tick();
      check(S.settings.dropFixed !== prev && S.review.chapter === '乙', '自动移除切换保留筛选');
      mock((url, opts) => url.startsWith('/api/records/wrong')
        ? new Promise(resolve => pending.push({resolve})) : real(url, opts));
      const review = loadReview('wrong'); await tick(); go('home');
      pending.at(-1).resolve({list:[]}); await review;
      check(S.tab === 'home', '已离开回顾页不会被旧响应拉回');

      openOnboarding();
      S.ob.step = 3;
      S.ob.draft.aiKey = 'offline-only';
      S.ob.draft.aiModel = 'offline-only';
      renderOnboarding();
      const agent = (url, opts) => url.startsWith('/api/ai/agents/');
      mock((url, opts) => agent(url) ? (url.endsWith('/test') ? {error:'API 错误 401'} : {ok:true}) : real(url,opts));
      await obTestAi();
      check(S.ob.aiState.status === 'fail' && S.ob.aiState.msg.includes('401') &&
        S.ob.aiState.msg.includes('拒绝'), 'AI 测试失败可重试');
      let tried = 0;
      mock((url, opts) => {
        if (!agent(url)) return real(url,opts);
        if (url.endsWith('/test')) tried++;
        throw Error('未能写入配置');
      });
      await obTestAi();
      check(tried === 0 && S.ob.aiState.status === 'fail' && S.ob.aiState.msg.includes('未能写入'), '写入失败不测试旧配置');
      $('#ob-ai-key').value = '';
      await obTestAi();
      check(S.ob.draft.aiKey === '' && S.ob.aiState.status === 'fail', '清空输入不重用旧 Key');
      $('#ob-ai-key').value = 'offline-only';
      mock((url, opts) => !agent(url) ? real(url,opts) : url.endsWith('/test')
        ? new Promise(resolve => pending.push({resolve})) : {ok:true});
      const lateAi = obTestAi(); await tick();
      $('[data-ob-ai-skip]').click();
      pending.at(-1).resolve({ok:true,content:'收到'}); await lateAi;
      check(S.ob.step === 4 && !S.ob.aiState && localStorage.getItem(AI_OB_KEY) === 'skip', '跳过后响应不覆盖设置');
      S.ob = null;
      openAiOnboard(); S.aiOb.step = 1; S.aiOb.key = 'offline-only'; renderAiOnboard();
      mock((url,opts) => agent(url) ? (url.endsWith('/test') ? {error:'API 错误 429'} : {ok:true}) : real(url,opts));
      await aiOnboardTest();
      check(S.aiOb.state === 'fail' && S.aiOb.msg.includes('限流'), '独立引导同样处理失败');
    } finally { window.__LOCAL_API_PROMISE__ = old; }
    return passed;
  });
  assert.ok(checks.length >= 14);
  console.log('✓',checks.length, checks.join('、'));
});
