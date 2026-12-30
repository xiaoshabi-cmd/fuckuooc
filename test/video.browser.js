const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { VideoTracker } = require('../utils/video');

async function main() {
    const browser = await chromium.launch({ channel: process.env.TEST_CHANNEL || 'msedge' });
    try {
        const page = await browser.newPage();
        await page.setContent(`<li><div class="oneline active"></div>
          <button class="basic complete" onclick="window.wrong=true"><i class="icon-video"></i></button>
          <button class="basic" onclick="setTimeout(()=>window.clip='new',200)"><i class="icon-video"></i></button>
          </li><video></video>`);
        await page.evaluate(() => {
            window.clip = 'old';
            const v = document.querySelector('video');
            Object.defineProperties(v, {
                currentSrc: { get: () => 'https://example.org/' + window.clip },
                readyState: { value: 4 }, paused: { value: false },
                currentTime: { value: 99 }, duration: { value: 100 },
                ended: { get: () => !!window.finished }
            });
        });
        const tracker = new VideoTracker('test-video', console.log);
        tracker.watched.add('/old');
        assert.equal(await tracker.findUnwatchedVideo(page),true);
        assert.equal(await page.evaluate(()=>window.wrong),undefined);
        assert.equal(await page.evaluate(()=>window.clip),'new');
        await page.evaluate(()=>setTimeout(()=>window.finished=true,400));
        await tracker.playVideo(page,true);
        assert.equal(await page.evaluate(()=>window.finished),true);
        await page.locator('video').evaluate(v=>v.remove());
        await assert.rejects(tracker.playVideo(page,true),/播放器已消失/);
        const frozen = {locator:()=>({isVisible:async()=>false}), evaluate:async()=>({currentTime:0,duration:10}),waitForTimeout:async()=>{}};
        const now = Date.now;
        let time = 0;
        try {
            Date.now = () => (time += 121000);
            await assert.rejects(tracker.playVideo(frozen,true),/播放停滞/);
        } finally { Date.now = now; }
        console.log('PASS');
    } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
