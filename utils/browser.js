const { chromium } = require('playwright');
const { HEADLESS, SLOW_MO, BROWSER_CHANNEL } = require('./config');

const LAUNCH_ARGS = [
    '--disable-blink-features=AutomationControlled',
    '--disable-infobars',
    '--start-maximized',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--mute-audio'
];

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// 自动回退顺序：先试本机 Chrome，再试 Edge，最后用 Playwright 内置 Chromium
// null 表示不指定 channel，使用内置浏览器
const AUTO_CHANNEL_CANDIDATES = ['chrome', 'msedge', null];

function describeChannel(channel) {
    if (channel === 'msedge') return 'Microsoft Edge';
    if (channel === 'chrome') return 'Google Chrome';
    if (!channel) return '内置 Chromium';
    return channel;
}

// 用户显式配置则只试该通道（意图明确，失败就报错）；
// 留空则按 Chrome -> Edge -> Chromium 自动回退
function resolveChannelCandidates() {
    const configured = String(BROWSER_CHANNEL || '').trim();
    if (configured) {
        return /^(default|auto)$/i.test(configured) ? AUTO_CHANNEL_CANDIDATES : [configured];
    }
    return AUTO_CHANNEL_CANDIDATES;
}

async function createContext(browser) {
    const context = await browser.newContext({
        userAgent: USER_AGENT,
        viewport: null
    });

    await context.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3] });
        Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh', 'en'] });
        window.chrome = { runtime: {} };
    });

    return context;
}

async function launchBrowser({ headless = HEADLESS } = {}) {
    const candidates = resolveChannelCandidates();
    const failures = [];

    for (const channel of candidates) {
        let browser = null;
        try {
            browser = await chromium.launch({
                headless,
                slowMo: SLOW_MO,
                ...(channel ? { channel } : {}),
                args: LAUNCH_ARGS,
                ignoreDefaultArgs: ['--enable-automation']
            });

            const context = await createContext(browser);
            const page = await context.newPage();
            return { browser, context, page };
        } catch (err) {
            failures.push(`${describeChannel(channel)}: ${err.message.split('\n')[0]}`);
            console.log(`⚠️ 启动失败（${describeChannel(channel)}）: ${err.message.split('\n')[0]}`);
            if (browser) {
                await browser.close().catch(() => {});
            }
        }
    }

    throw new Error(
        `所有浏览器通道都启动失败：\n  ${failures.join('\n  ')}\n`
        + '请安装 Google Chrome 或 Microsoft Edge，'
        + '或在 config.txt 中设置 BROWSER_CHANNEL=msedge / chrome，'
        + '也可先执行 npx playwright install chromium 安装内置浏览器。'
    );
}

// 在主页面或任意 iframe 中查找可见元素
async function locateInAnyFrame(page, selector) {
    const locator = page.locator(selector);
    if (await locator.count() > 0 && await locator.first().isVisible().catch(() => false)) {
        return locator.first();
    }
    for (const frame of page.frames()) {
        try {
            const fl = frame.locator(selector);
            if (await fl.count() > 0) {
                console.log(`🔎 在 Iframe (${frame.url()}) 中找到了 ${selector}`);
                return fl.first();
            }
        } catch {
            // 跨域 frame 或已销毁，忽略
        }
    }
    return null;
}

// 模拟人类鼠标点击
async function humanClick(page, element) {
    const box = await element.boundingBox();
    if (!box) {
        await element.click({ timeout: 5000, force: true });
        return;
    }
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // 随机偏移钳制在元素尺寸 1/4 以内，避免移出元素边界触发 mouseleave
    const maxDx = Math.min(5, box.width / 4);
    const maxDy = Math.min(5, box.height / 4);
    await page.mouse.move(x + (Math.random() * 2 - 1) * maxDx, y + (Math.random() * 2 - 1) * maxDy, { steps: 5 });
    await page.waitForTimeout(100 + Math.random() * 200);
    await page.mouse.click(x, y);
}

// 通用阿里云验证码处理
// locateFn: (selector) => Promise<Locator|null>
// checkEnabledFn: () => Promise<boolean> — 检查目标按钮是否已启用
async function handleCaptcha(page, locateFn, checkEnabledFn, maxRetries = 10, log) {
    const _log = log || console.log;
    _log('🛡️ 处理智能验证...');
    while (maxRetries > 0) {
        const verifyBox = await locateFn('#aliyunCaptcha-checkbox-icon');

        if (!verifyBox) {
            // 验证码可能延迟出现：先确认目标按钮是否已经可用，
            // 可用即视为通过；否则等一轮再看，别急着判定成功。
            if (await checkEnabledFn()) {
                _log('✅ 无需验证码，已可提交');
                return true;
            }
            await page.waitForTimeout(2000);
            maxRetries--;
            continue;
        }

        try {
            await verifyBox.scrollIntoViewIfNeeded();
            await humanClick(page, verifyBox);
        } catch {
            // 验证码元素消失或不可点击，下一轮重新定位
        }

        await page.waitForTimeout(2000);

        if (await checkEnabledFn()) {
            _log('✅ 智能验证成功');
            return true;
        }

        _log(`⚠️ 验证重试中... (剩余: ${maxRetries - 1})`);
        const failIcon = await locateFn('.aliyunCaptcha-checkbox-icon-fail, .aliyunCaptcha-refresh');
        if (failIcon) {
            try { await humanClick(page, failIcon); } catch { /* 刷新图标可能瞬时消失 */ }
        }

        await page.waitForTimeout(1000 + Math.random() * 1000);
        maxRetries--;
    }
    return false;
}

module.exports = {
    launchBrowser,
    locateInAnyFrame,
    humanClick,
    handleCaptcha,
    // 供测试 / 诊断使用
    resolveChannelCandidates,
    describeChannel
};
