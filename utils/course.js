const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR } = require('./config');
const { VideoTracker } = require('./video');
const { processQuizQuestions, clickQuizTaskIfAvailable } = require('./quiz');
const { clickDiscussionTaskIfAvailable, handleLearningDiscussionTask, isDiscussionTask } = require('./discussion');

// Angular 只渲染已展开的子树。每次重新读目录，以路由去重，不能保存 DOM 下标。
async function nextSection(page, seen) {
    const item = await page.evaluate(keys => {
        const visited = new Set(keys);
        const chapters = [...document.querySelectorAll('.catalogItem')];
        if (!chapters.length) throw new Error('课程目录尚未加载');
        for (const chapter of chapters) {
            const header = chapter.querySelector('.basic.chapter');
            if (!header || header.classList.contains('complete')) continue;
            for (const block of chapter.querySelectorAll('.basic')) {
                const label = block.querySelector(':scope > .oneline');
                if (!label || !label.getClientRects().length || block.classList.contains('complete')) continue;
                const key = block.getAttribute('href') || block.parentElement.id;
                if (!key || visited.has(key)) continue;
                const title = label.innerText.trim();
                const expanded = [...block.parentElement.querySelectorAll('.basic > .oneline')]
                    .some(other => other !== label && other.getClientRects().length);
                const active = label.classList.contains('active') || block.classList.contains('active');
                if (!expanded && !active) block.click();
                return { key, title, chapter: block === header, expanded, active };
            }
        }
        return null;
    }, [...seen]);
    if (item) seen.add(item.key);
    return item;
}

async function readSection(page, item) {
    return page.evaluate(key => {
        const block = [...document.querySelectorAll('.catalogItem .basic')].find(el =>
            (el.getAttribute('href') || el.parentElement.id) === key && el.querySelector(':scope > .oneline'));
        if (!block) return null;
        const root = block.parentElement;
        const children = [...root.querySelectorAll('.basic > .oneline')].filter(el => el.getClientRects().length).length > 1;
        const locked = /闯关模式|请先完成之前/.test(root.innerText);
        const active = block.matches('.active') || !!block.querySelector('.oneline.active');
        const resources = [...root.querySelectorAll('.icon-video,.tag-source-name')].filter(el => el.getClientRects().length).length;
        const quiz = [...root.querySelectorAll('.basic:not(.complete) .tag-source-name')].some(el => el.getClientRects().length && /测验|测试|quiz/i.test(el.innerText));
        return { children, locked, active, resources, quiz, pending: block.classList.contains('uncomplete') };
    }, item.key);
}

async function waitForSection(page, item) {
    for (let i = 0; i < 32; i++) {
        const state = await readSection(page, item);
        if (state && (state.children || state.locked ||
            (!item.chapter && state.active && (state.resources || i >= 12)))) return state;
        await page.waitForTimeout(250);
    }
    throw new Error('目录或小节加载超时');
}

async function handleQuiz(page, courseId, log, options) {
    if (options.videoDebug) return '视频调试模式，测验待处理';
    const opened = await clickQuizTaskIfAvailable(page);
    if (!opened && !await page.locator('.queContainer:visible').count()) return '未找到可用测验入口';
    const passed = await processQuizQuestions(page, log, courseId);
    if (!passed) return '测验未确认通过，请人工检查';
    const ok = page.locator('.layui-layer-btn0:visible').first();
    if (await ok.count()) await ok.click({ timeout: 3000 });
    return null;
}

async function scanCourse(page, tracker, log, options, visitQuiz, report) {
    const seen = new Set();
    const pending = [];
    const defer = (item, reason) => {
        pending.push({ key: item.key, title: item.title, reason });
        log('待处理 ' + item.title + ' — ' + reason);
        report(pending);
    };
    await page.waitForSelector('.catalogItem .basic.chapter > .oneline', { timeout: 20000 });
    while (!options.signal?.aborted) {
        const item = await nextSection(page, seen);
        if (!item) break;
        log('检查 ' + item.title);
        try {
            const state = await waitForSection(page, item);
            if (state.children) continue;
            if (state.locked) { defer(item, '闯关锁定，请先完成前置任务'); continue; }
            if (item.chapter) { defer(item, '章节未展开'); continue; }
            if (!state.active) throw new Error('小节未激活');
            tracker.beginSection(item.key, state.pending);
            let played = false;
            while (!options.signal?.aborted && await tracker.findUnwatchedVideo(page)) {
                const src = await tracker.playVideo(page, options.videoDebug);
                if (!src) throw new Error('未确认视频播放结束');
                await tracker.markCurrentWatched(page, src);
                played = true;
                await page.waitForTimeout(1000);
            }
            if (options.signal?.aborted) break;
            if (tracker.loadFailed) defer(item, '部分视频加载超时');
            const quiz = /测验|测试|quiz/i.test(item.title) || state.quiz;
            if (quiz) {
                const reason = await visitQuiz(item);
                if (reason) defer(item, reason);
                continue;
            }
            if (options.enableDiscussion && !options.enableTaskWorker &&
                (await isDiscussionTask(page) || await clickDiscussionTaskIfAvailable(page))) {
                await handleLearningDiscussionTask(page, tracker.courseId, log, options);
                continue;
            }
            if (state.pending && !tracker.loadFailed && (await readSection(page, item))?.pending) {
                defer(item, played ? '视频已播放，官网尚未确认完成' : '官网仍标记未完成');
            }
        } catch (err) {
            if (page.isClosed() || options.signal?.aborted) throw err;
            defer(item, String(err.message).split('\n')[0].slice(0,180));
        }
    }
    if (!seen.size && await page.locator('.chapter.uncomplete').count()) throw new Error('目录异常，无法定位未完成章节');
    const remaining = await page.locator('.catalogItem .basic.chapter.uncomplete > .oneline').allInnerTexts();
    if (!pending.length && !options.signal?.aborted) {
        for (const title of remaining) defer({ title: title.trim(), key: title.trim() }, '官网仍显示章节未完成');
    }
    report(pending);
    return pending;
}

async function learnCourse(page, courseId, log, options = {}) {
    const tracker = new VideoTracker(courseId, log);
    const file = path.join(DATA_DIR, 'pending-' + courseId + '.json');
    return scanCourse(page, tracker, log, options,
        () => handleQuiz(page, courseId, log, options),
        pending => fs.writeFileSync(file, JSON.stringify(pending, null, 2), 'utf8'));
}

module.exports = { learnCourse, nextSection, waitForSection, scanCourse };
