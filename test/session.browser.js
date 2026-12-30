const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { smsLogin } = require('../utils/session');

async function testSession() {
    const browser = await chromium.launch({ channel: process.env.TEST_CHANNEL || 'msedge' });
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uooc-test-'));
    try {
        let prompts = 0;
        for (const valid of [false, true, false]) {
            const context = await browser.newContext();
            await context.addCookies([{ name: 'other', value: 'private', url: 'https://example.org' }]);
            await context.route('**/*', async route => {
                const request = route.request();
                const cookie = await request.headerValue('cookie');
                let body;
                if (request.url().endsWith('/user/login')) {
                    prompts++;
                    body = `<button onclick="document.cookie='session=ok;path=/';parent.finish()">验证码登录</button>`;
                } else if (valid && cookie?.includes('session=ok')) {
                    body = '<script>window.isLogin="1"</script>';
                } else {
                    body = `<button id="loginBtn" onclick="document.querySelector('iframe').src='/user/login'">登录</button>
                        <iframe></iframe><script>window.finish=()=>{loginBtn.remove();window.isLogin='1'}</script>`;
                }
                await route.fulfill({ contentType: 'text/html; charset=utf-8', body });
            });
            const before = prompts;
            await smsLogin(await context.newPage(), dir, AbortSignal.timeout(15000));
            assert.equal(prompts - before, valid ? 0 : 1);
            const state = JSON.parse(await fs.readFile(path.join(dir, 'session.json')));
            assert.deepEqual(state.cookies.map(c => c.name), ['session']);
            await context.close();
        }
    } finally {
        await browser.close();
        await fs.unlink(path.join(dir, 'session.json')).catch(() => {});
        await fs.rmdir(dir);
    }
}
testSession().catch(error => { console.error(error); process.exitCode = 1; });
