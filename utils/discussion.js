const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');
const { safeTaskNavigate } = require('./task_page');

const DISCUSSION_TYPES = [10, 20, 30];
const DISCUSSION_KEYWORDS = ['讨论', '提问', '发言', '交流', '问答', '论坛', '话题'];
const PROBE_TEXT_RE = /(sandbox-auto-reply|interval-probe|cooldown-|window-|cross-area-probe|ui-cross-probe|controlled-)/i;

let discussionQueue = Promise.resolve();
let nextCommentAt = 0;

function discussionStateFile(courseId) {
    return path.join(DATA_DIR, `discussion_${courseId}.json`);
}

function loadDiscussionState(courseId) {
    const filePath = discussionStateFile(courseId);
    if (!fs.existsSync(filePath)) {
        return { postedThreadIds: [], usedContents: [], posts: [] };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        if (!Array.isArray(parsed.postedThreadIds)) throw new Error('invalid history');
        return {
            postedThreadIds: Array.isArray(parsed.postedThreadIds) ? parsed.postedThreadIds : [],
            usedContents: Array.isArray(parsed.usedContents) ? parsed.usedContents : [],
            posts: Array.isArray(parsed.posts) ? parsed.posts : []
        };
    } catch {
        throw new Error('讨论记录无法读取，为避免重复回复，已暂停该课程');
    }
}

function saveDiscussionState(courseId, state) {
    const file = discussionStateFile(courseId);
    fs.writeFileSync(file + '.tmp', JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(file + '.tmp', file);
}

function normalizeText(value) {
    return String(value || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim();
}

async function fetchJson(page, url, method = 'GET', body = null) {
    return page.evaluate(async ({ targetUrl, httpMethod, payload }) => {
        const options = {
            method: httpMethod,
            credentials: 'include',
            signal: AbortSignal.timeout(20000),
            headers: {}
        };

        if (payload) {
            options.headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
            options.body = new URLSearchParams(payload).toString();
        }

        const response = await fetch(targetUrl, options);
        if (response.status === 429) return { code: 600, msg: '请求受限' };
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const text = await response.text();
        try {
            return JSON.parse(text);
        } catch {
            throw new Error('讨论接口未返回 JSON，请检查登录状态');
        }
    }, {
        targetUrl: url,
        httpMethod: method,
        payload: body
    });
}

async function fetchDiscussionList(page, courseId, type, pageNo = 1, pageSize = 12) {
    const url = `https://www.uooc.net.cn/Home/Threads/list?cid=${courseId}&onlyteacher=0&page=${pageNo}&pagesize=${pageSize}&type=${type}`;
    const json = await fetchJson(page, url);
    if (Number(json?.code) !== 1) throw new Error('讨论列表请求失败 ' + json?.code);
    return Array.isArray(json.data?.data) ? json.data.data : [];
}

async function fetchDiscussionDetail(page, courseId, tid) {
    const url = `https://www.uooc.net.cn/Home/Threads/details?ask_page=1&ask_pagesize=10&cid=${courseId}&page=1&pagesize=20&tid=${tid}`;
    const json = await fetchJson(page, url);
    if (Number(json?.code) !== 1 || !json.data) throw new Error('讨论详情请求失败 ' + json?.code);
    return json.data;
}

function pickCopiedContent(detail, state) {
    if (!detail) return '';
    const myUid = detail.threads?.my_uid;
    const used = new Set(state.usedContents || []);
    const candidates = [];

    for (const post of detail.posts?.data || []) {
        const text = normalizeText(post.content);
        if (!text) continue;
        if (myUid != null && String(post.create_uid) === String(myUid)) continue;
        if (used.has(text)) continue;
        if (PROBE_TEXT_RE.test(text)) continue;
        candidates.push(text);
    }

    if (candidates.length > 0) {
        candidates.sort((left, right) => right.length - left.length);
        return candidates[0];
    }

    const fallback = normalizeText(detail.threads?.content || '');
    if (fallback && !used.has(fallback) && !PROBE_TEXT_RE.test(fallback)) {
        return fallback;
    }
    return '';
}

async function postReply(page, courseId, tid, content) {
    return fetchJson(page, 'https://www.uooc.net.cn/Home/Threads/reply', 'POST', {
        cid: String(courseId),
        tid: String(tid),
        content
    });
}

function unavailable(row) {
    return !row || [row.disabled, row.is_delete, row.is_close_thread].some(v => [true, 1, '1', 'true'].includes(v));
}

function eligible(row, seen) {
    const id = Number(row?.tid);
    if (!Number.isSafeInteger(id) || id < 1 || unavailable(row) || seen.has(id)) return false;
    seen.add(id);
    return true;
}

function stopped(page, options) {
    return page.isClosed() || options.signal?.aborted || options.discussionRun?.halt;
}

async function runWithCommentCooldown(page, task, options, log) {
    const runner = async () => {
        if (nextCommentAt > Date.now()) log('等待评论间隔，停止任务可取消');
        while (!stopped(page, options) && Date.now() < nextCommentAt) {
            await new Promise(resolve => setTimeout(resolve, Math.min(300, nextCommentAt - Date.now())));
        }
        if (stopped(page, options)) return null;
        try {
            const result = await task();
            if (Number(result?.code) === 600) nextCommentAt = Date.now() + 120000;
            return result;
        } finally {
            nextCommentAt = Math.max(nextCommentAt, Date.now() + (options.discussionIntervalMs || 65000));
        }
    };
    const chained = discussionQueue.then(runner, runner);
    discussionQueue = chained.catch(() => {});
    return chained;
}

function parseTidFromUrl(url) {
    const match = String(url || '').match(/\/discussdetail\/\w+\/(\d+)/);
    return match ? match[1] : '';
}

async function getCurrentDiscussionContext(page) {
    return page.evaluate(() => {
        const href = location.href;
        const bodyText = document.body.innerText || '';
        const activeText = (document.querySelector('.oneline.active, .basic.active')?.innerText || '').replace(/\s+/g, ' ').trim();
        const threadLink = document.querySelector('a[href*="#/discussdetail/"]');
        const threadHref = threadLink ? threadLink.getAttribute('href') || '' : '';
        return { href, bodyText, activeText, threadHref };
    });
}

function guessDiscussionType(context) {
    const text = `${context.activeText || ''} ${context.bodyText || ''}`;
    if (text.includes('学生提问') || text.includes('提问')) return 10;
    if (text.includes('随堂讨论') || text.includes('专题讨论')) return 20;
    return 30;
}

function hasDiscussionKeyword(text) {
    return DISCUSSION_KEYWORDS.some(keyword => String(text || '').includes(keyword));
}

async function submitCopiedReply(page, courseId, tid, state, log, options = {}) {
    if (stopped(page, options) || state.postedThreadIds.some(id => String(id) === String(tid))) return false;
    const detail = await fetchDiscussionDetail(page, courseId, tid);
    const thread = detail.threads;
    if (unavailable(thread)) return false;
    const mine = uid => thread.my_uid != null && String(uid) === String(thread.my_uid);
    if (mine(thread.create_uid) || detail.posts?.data?.some(post => mine(post.create_uid))) return false;
    const content = pickCopiedContent(detail, state);
    if (!content) return false;
    if (options.discussionPreview) {
        log('预览：可回复帖子 ' + tid + '，候选内容 ' + content.length + ' 字，未发送');
        state.usedContents.push(content);
        return true;
    }
    const result = await runWithCommentCooldown(page, () => postReply(page, courseId, tid, content), options, log);
    if (!result) return false;
    if (Number(result.code) === 600) {
        if (options.discussionRun) options.discussionRun.halt = true;
        log('官网限制回复频率，暂停本课讨论，不重发');
        return false;
    }
    if (Number(result.code) !== 1) throw new Error('回复未确认，状态码 ' + result.code);
    state.postedThreadIds.push(Number(tid));
    state.usedContents.push(content);
    state.posts.push({ tid: Number(tid), pid: result.data?.data?.pid || 0, content, createdAt: new Date().toISOString() });
    saveDiscussionState(courseId, state);
    log('帖子 ' + tid + ' 回复成功');
    return true;
}

async function runCourseDiscussionAutomation(page, courseId, log, options = {}) {
    const state = loadDiscussionState(courseId);
    const run = options.discussionRun || { attempted: new Set(), failures: 0 };
    options = { ...options, discussionRun: run };
    const seen = new Set(state.postedThreadIds.map(Number));
    let count = 0;
    let checked = 0;
    if (stopped(page, options)) return 0;
    await safeTaskNavigate(page, 'https://www.uooc.net.cn/home/course/' + courseId + '#/discusscom', {
        waitUntil: 'domcontentloaded', timeout: 60000, settleMs: 2000
    });
    scan: for (const type of DISCUSSION_TYPES) {
        for (let n = 1; n <= (options.discussionScanPages || 1); n++) {
            if (stopped(page, options)) break scan;
            const rows = await fetchDiscussionList(page, courseId, type, n);
            if (!rows.length) break;
            for (const row of rows) {
                if (stopped(page, options)) break scan;
                if (!eligible(row, seen) || run.attempted.has(Number(row.tid))) continue;
                run.attempted.add(Number(row.tid));
                checked++;
                try {
                    if (await submitCopiedReply(page, courseId, row.tid, state, log, options)) {
                        count++;
                        run.failures = 0;
                        // 实际回复后立即交回调度器核对成绩，预览则继续扫描。
                        if (!options.discussionPreview) break scan;
                    }
                } catch (err) {
                    run.failures++;
                    log('帖子 ' + row.tid + ' 处理失败：' + err.message);
                    if (run.failures >= 5 || err.code || /请求失败 600/.test(err.message)) {
                        run.halt = true;
                        log('本课讨论暂停，请检查接口或本地记录');
                        break scan;
                    }
                }
            }
        }
    }
    log('检查 ' + checked + ' 个新帖，' + (options.discussionPreview ? '预览候选 ' : '已回复 ') + count + ' 条');
    return count;
}

async function clickDiscussionTaskIfAvailable(page) {
    return page.evaluate(keywords => {
        for (const block of document.querySelectorAll('.basic')) {
            if (block.classList.contains('complete') || block.dataset.discussionHandled === '1') continue;
            const tag = block.querySelector('.tag-source-name')?.innerText || '';
            const title = block.innerText || '';
            const text = `${tag} ${title}`.replace(/\s+/g, ' ');
            if (!keywords.some(keyword => text.includes(keyword))) continue;
            try {
                block.scrollIntoView({ block: 'center' });
            } catch {}
            block.click();
            block.dataset.discussionHandled = '1';
            return true;
        }
        return false;
    }, DISCUSSION_KEYWORDS);
}

async function handleLearningDiscussionTask(page, courseId, log, options = {}) {
    const state = loadDiscussionState(courseId);
    const context = await getCurrentDiscussionContext(page);
    let tid = parseTidFromUrl(context.href);

    if (!tid && context.threadHref) {
        tid = parseTidFromUrl(context.threadHref);
    }

    if (!tid) {
        const type = guessDiscussionType(context);
        const list = await fetchDiscussionList(page, courseId, type, 1, 10);
        const target = list.find(thread => eligible(thread, new Set(state.postedThreadIds.map(Number))));
        tid = target ? String(target.tid) : '';
    }

    if (!tid) {
        log('⚠️ 学习流讨论任务：未定位到讨论贴');
        return false;
    }

    const ok = await submitCopiedReply(page, courseId, tid, state, log, options);
    if (!ok) return false;
    await page.waitForTimeout(1000);
    return true;
}

async function isDiscussionTask(page) {
    return page.evaluate(keywords => {
        if (document.querySelector('video')) return false;
        const activeText = (document.querySelector('.oneline.active, .basic.active')?.innerText || '').replace(/\s+/g, ' ');
        if (keywords.some(keyword => activeText.includes(keyword))) return true;

        const bodyText = document.body.innerText || '';
        if (bodyText.includes('讨论区') && bodyText.includes('回复')) return true;
        if (document.querySelector('textarea') &&
            Array.from(document.querySelectorAll('button, a')).some(element => {
                const text = (element.innerText || '').trim();
                return text.includes('回复') || text.includes('发送');
            })) {
            return true;
        }
        if (document.querySelector('a[href*="#/discussdetail/"]')) return true;
        return false;
    }, DISCUSSION_KEYWORDS);
}

module.exports = {
    runCourseDiscussionAutomation,
    clickDiscussionTaskIfAvailable,
    handleLearningDiscussionTask,
    isDiscussionTask,
    hasDiscussionKeyword
};
