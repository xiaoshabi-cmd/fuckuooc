const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { scanCourse } = require('../utils/course');
const { VideoTracker } = require('../utils/video');
const { clickQuizTaskIfAvailable } = require('../utils/quiz');

async function main() {
    const browser = await chromium.launch({ channel: process.env.TEST_CHANNEL || 'msedge' });
    try {
        const page = await browser.newPage();
        const node = (id, text, body, cls = '') => `<li id="s${id}">
          <div href="#/${id}" class="basic uncomplete ${cls}" onclick="expand(this)">
          <div class="oneline">${text}</div></div>
          <ul hidden>${body}</ul></li>`;
        const chapter = (id, body) => node(id, '第' + id + '章', body, 'chapter')
            .replace('<li ', '<li class="catalogItem" ');
        const video = '<div class="basic"><i class="icon-video">视频</i></div>';
        const quiz = '<div class="basic" onclick="window.opened=true"><span class="tag-source-name">测验</span></div>';
        await page.setContent(`<ul>
            ${chapter('1',node('1.2','1.2',node('1.2.3','漏看视频',video)) +
                node('1.3','锁定节','<div>闯关模式</div>'))}
            ${chapter('9',node('9.7','第九章测验',quiz))}
            ${chapter('10',node('10.1','后续视频',video))}
        </ul><script>
        function expand(el) {
            document.querySelectorAll('.active').forEach(e=>e.classList.remove('active'));
            el.classList.add('active');
            el.firstElementChild.classList.add('active');
            setTimeout(()=>el.nextElementSibling.hidden=false,60);
        }
        document.querySelector('#s9 > ul').hidden=false;
        expand(document.querySelector('#s9 .basic:not(.chapter)'));
        </script>`);
        const tracker = new VideoTracker('test-traversal',()=>{});
        tracker.watched.add('/old');
        const played = [];
        tracker.findUnwatchedVideo = async () => !tracker.isWatched('https://example.org/old') &&
            await page.locator('.icon-video:visible').count() > 0 && !tracker.section.endsWith('9.7');
        tracker.playVideo = async () => { played.push(tracker.section); return 'https://example.org/old'; };
        const pending = await scanCourse(page,tracker,console.log,{},async()=>{
            assert.ok(await clickQuizTaskIfAvailable(page));
            throw new Error('模拟测验异常');
        },()=>{});
        assert.equal(await page.evaluate(()=>window.opened),true);
        assert.deepEqual(played,['#/1.2.3','#/10.1']);
        assert.ok(pending.some(x=>x.key==='#/1.3' && x.reason.includes('闯关')));
        assert.equal(pending.filter(x=>x.reason==='模拟测验异常').length,1);
        console.log('PASS');
    } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
