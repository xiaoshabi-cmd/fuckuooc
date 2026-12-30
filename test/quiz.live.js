const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { answerOneQuestion, findQuestions, processQuizQuestions } = require('../utils/quiz');
const { CAPABILITIES } = require('../utils/config');

async function main() {
    assert.equal(CAPABILITIES.vision, true, '需要开启图片输入');
    const browser = await chromium.launch({ channel: process.env.TEST_CHANNEL || 'msedge' });
    try {
        const page = await browser.newPage();
        await page.setContent('<div hidden class="queContainer">隐藏模板</div><iframe></iframe>');
        const frame = page.frames()[1];
        const choices = (type, labels) => labels.map((text,i) =>
            `<label class="ti-a"><input type="${type}" value="${i}">${text}</label><br>`).join('');
        await frame.setContent(`
            <p class="queItems-type">单选题</p><div class="queContainer">2+3 等于几？<br>${choices('radio',['A. 4','B、5'])}</div>
            <p class="queItems-type">多选题</p><div class="queContainer">选出所有偶数<br>${choices('checkbox',['A. 2','B. 3','C. 4'])}</div>
            <p class="queItems-type">判断题</p><div class="queContainer">1 大于 9。<br>${choices('radio',['A. 正确','B. 错误'])}</div>
            <p class="queItems-type">填空题</p><div class="queContainer">3+4 等于几？只填数字<input type="text"></div>
            <p class="queItems-type">单选题</p><div class="queContainer">图中有几个圆？<br>
                <svg width="190" height="50"><circle cx="30" cy="25" r="16"/><circle cx="90" cy="25" r="16"/><circle cx="150" cy="25" r="16"/></svg>
                <br>${choices('radio',['A. 2','B. 3','C. 5'])}</div>
            <p class="queItems-type">填空题</p><div class="queContainer">填写图中数字，只填数字<br><img><input type="text"></div>
            <div class="queContainer"><img src="data:image/png;base64,AA==" width="20" height="20"><input type="text"></div>`);
        await frame.evaluate(() => {
            const c = document.createElement('canvas');
            c.width = 140; c.height = 60;
            const ctx = c.getContext('2d');
            ctx.font = '44px Arial';
            ctx.fillText('863',10,48);
            document.querySelector('img').src = c.toDataURL();
        });
        const questions = await findQuestions(page,console.log);
        assert.equal(questions.length,7);
        for (const [i,expected] of [[0,['1']],[1,['0','2']],[2,['1']],[3,'7'],[4,['1']],[5,'863']]) {
            const q = questions[i];
            await answerOneQuestion(q,page,console.log);
            const value = i === 3 || i === 5 ? await q.locator('input').inputValue()
                : await q.locator(':checked').evaluateAll(nodes => nodes.map(n => n.value));
            assert.deepEqual(value,expected);
        }
        await assert.rejects(answerOneQuestion(questions[6],page,console.log), /题图未加载/);
        await frame.setContent('<p class="queItems-type">填空题</p>' +
            '<div class="queContainer"><img src="data:image/png;base64,AA==" width="20" height="20"><input type="text"></div>' +
            '<div class="queContainer">6+5 等于几？只填数字<input type="text"></div>' +
            '<button onclick="window.sent=true">提交试卷</button>');
        await assert.rejects(processQuizQuestions(page, console.log, 'example'), /未提交：1$/);
        assert.equal(await frame.locator('input').last().inputValue(), '11');
        assert.equal(await frame.evaluate(() => !!window.sent), false);
        console.log('PASS');
    } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
