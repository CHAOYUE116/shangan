import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';

await withApp(async({page})=>{
  await page.locator('[data-tab=exam]').click();
  const preview=await page.locator('.exam-card .module-count').first().innerText();
  assert.match(preview,/10 题 · 9 分 10 秒/);
  await page.locator('[data-act=exam][data-n="10"]').click();
  await page.waitForFunction(()=>S.practice.open&&S.practice.exam);
  assert.deepEqual(await page.evaluate(()=>[S.practice.limitSec,loadSession().limitSec]),[550,550]);
  await page.locator('#p-close').click();
  const deadline=await page.evaluate(()=>loadSession().deadline);
  await page.evaluate(async()=>{
    const sample=await fetchQuestions([1285,1293],[47,47]);
    window.fetchPool=async()=>sample;
  });
  await page.locator('[data-act=exam][data-n="10"]').click();
  await page.waitForSelector('#sheet [data-reduced-start]');
  assert.match(await page.innerText('#sheet'),/2 题.*1 分 50 秒/);
  assert.equal(await page.evaluate(()=>loadSession().deadline),deadline);
  await page.locator('[data-reduced-start]').click();
  assert.deepEqual(await page.evaluate(()=>[S.practice.qs.length,S.practice.limitSec,S.practice.exam]),[2,110,true]);
  const all=await page.evaluate(()=>[examDuration(10,'事业编·公基'),examDuration(10,'事业编·职测'),examDuration(1,'公务员·行测')]);
  assert.deepEqual(all,[450,550,60]);
  console.log('✓ 卡片与实际计时同源，缺题确认后才开始计时，原截止时间保持不变');
});
