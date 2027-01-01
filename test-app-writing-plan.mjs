import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';

await withApp(async({page,boot})=>{
  for(const [examType,scheme,disabled,subject] of [
    ['公务员','公务员·国考','公务员·行测','公务员·申论'],
    ['事业编','事业编·联考A类','事业编·职测','事业编·综应'],
  ]){
    await page.evaluate(({examType,scheme,disabled})=>{
      saveProfile({...S.profile,examType,scheme,excluded:[disabled]});
      S.lib.subject=disabled;
    },{examType,scheme,disabled});
    await boot();
    assert.match(await page.innerText('.home-hero'),/练一份材料/);
    assert.doesNotMatch(await page.innerText('.home-hero'),/20 道|练习 20|20 题/);
    await page.locator('.hero-btn').click();
    await page.waitForSelector('#grade-input');
    assert.deepEqual(await page.evaluate(()=>[S.practice.subject,S.practice.qs.length,!!currentQ().material]),[subject,1,true]);
    await page.locator('#p-close').click();
    await page.locator('[data-tab=exam]').click();
    await page.waitForSelector('[data-act=writing-papers]');
    assert.equal(await page.locator('[data-act=exam]').count(),0);
    await page.locator('[data-act=writing-papers]').click();
    await page.locator('.paper-item').first().waitFor();
    assert.equal(await page.evaluate(()=>S.lib.subject),subject);
    await page.locator('.paper-item').first().click();
    const modal=await page.innerText('#sheet');
    assert.doesNotMatch(modal,/交卷后出成绩单/);
    await page.locator('[data-act=paper-practice]').click();
    await page.waitForFunction(()=>S.practice.open&&S.practice.qs.length>0);
    assert.equal(await page.evaluate(()=>S.practice.exam),false);
    await page.evaluate(()=>{clearInterval(S.practice.timer); S.practice.open=false;localStorage.removeItem(SESSION_KEY)});
  }
  console.log('✓ 仅申论、仅综应首页显示一份原文，能开始作答和按卷练习');
});
