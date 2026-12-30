const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { collectCourseIds } = require('../utils/login');

async function testCatalog() {
    const browser = await chromium.launch({ channel: process.env.TEST_CHANNEL || 'msedge' });
    try {
        const page = await browser.newPage();
        await page.setContent(['查看成绩', '进入复习', '查看课程', '继续学习', '开始学习'].map((action, i) =>
            `<div class="course-item"><div class="course-info">
                <h3>课程${i}</h3>
                <a class="course-right-bottom-btn" href="/home/course/123456${i}">${action}</a>
            </div></div>`
        ).join('') + '<a href="/home/course/1234563">继续学习</a><a hidden href="/home/course/999999">开始学习</a>');
        assert.deepEqual(await collectCourseIds(page), [
            { id: '1234563', name: '课程3' },
            { id: '1234564', name: '课程4' }
        ]);
    } finally {
        await browser.close();
    }
}
testCatalog().catch(error => { console.error(error); process.exitCode = 1; });
