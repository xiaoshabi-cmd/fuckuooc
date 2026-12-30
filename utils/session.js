const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function scoped(state) {
    const allowed = host => /(^|\.)uooc\.net\.cn$/i.test(host);
    return state.cookies.filter(c => allowed(c.domain));
}

async function restore(context, file) {
    let state;
    try {
        state = scoped(JSON.parse(await fs.readFile(file, 'utf8')));
    } catch (e) {
        if (e.code === 'ENOENT') return;
        if (!(e instanceof SyntaxError || e instanceof TypeError)) throw e;
        console.warn('本地登录状态损坏，请重新登录');
        return;
    }
    await context.addCookies(state);
}

function authenticated() {
    return location.hostname === 'www.uooc.net.cn' &&
        !document.querySelector('#loginBtn') &&
        (['1', 'true'].includes(String(window.isLogin)) || !!window.appConfig?.userName);
}

async function smsLogin(page, dir, signal, loginOnly = false) {
    const file = path.join(dir, 'session.json');
    const context = page.context();
    await restore(context, file);
    await page.goto('https://www.uooc.net.cn/', { waitUntil: 'domcontentloaded' });
    if (!(await page.evaluate(authenticated))) {
        console.log('请在浏览器中使用配置的手机号完成验证码登录' + (loginOnly ? '，关闭窗口可取消' : '（限时 5 分钟）'));
        await page.locator('#loginBtn').click({ timeout: 15000 });
        await page.frameLocator('iframe[src*="/user/login"]').getByText('验证码登录', { exact: true })
            .click({ timeout: 6000 }).catch(() => console.log('请手动选择验证码登录'));
        const deadline = loginOnly ? Infinity : Date.now() + 300000;
        let previous;
        while (true) {
            if (signal?.aborted) throw new Error('登录已取消');
            if (Date.now() > deadline) throw new Error('验证码登录超时');
            await page.waitForTimeout(500);
            if (await page.evaluate(authenticated).catch(() => false)) break;
            if (loginOnly) {
                const state = await page.evaluate(() => JSON.stringify({
                    loginButton: !!document.querySelector('#loginBtn'),
                    loginFrame: !!document.querySelector('iframe[src*="/user/login"]'),
                    userNamePresent: !!window.appConfig?.userName,
                    loginFlagPresent: !!window.isLogin
                })).catch(() => null);
                if (state && state !== previous) console.log('页面状态', state);
                previous = state;
            }
        }
    } else {
        console.log('已复用 UOOC 登录状态');
    }
    const state = scoped({ cookies: await context.cookies() });
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = file + '.' + randomUUID();
    try {
        await fs.writeFile(temp, JSON.stringify({ cookies: state }), { mode: 0o600 });
        await fs.rename(temp, file);
    } finally {
        await fs.rm(temp, { force: true });
    }
    console.log('已保存 UOOC 登录状态');
}

module.exports = { smsLogin };
