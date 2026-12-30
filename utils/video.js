const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

function normalizeUrl(url) {
    if (!url) return null;
    try {
        const decoded = decodeURIComponent(url);
        return new URL(decoded.split('?')[0]).pathname;
    } catch {
        return decodeURIComponent(url);
    }
}

function getVideoSrc(page) {
    return page.evaluate(() => {
        const v = document.querySelector('video');
        return v ? (v.currentSrc || v.src || null) : null;
    });
}

class VideoTracker {
    constructor(courseId, log) {
        this.courseId = courseId;
        this.log = log;
        this.watched = new Set();
        const logFile = path.join(DATA_DIR, `${courseId}.txt`);
        if (fs.existsSync(logFile)) {
            const lines = fs.readFileSync(logFile, 'utf-8').split('\n').filter(l => l.trim());
            lines.forEach(l => this.watched.add(l.trim()));
            log(`📖 已加载观看记录，共 ${this.watched.size} 条`);
        } else {
            log('🆕 无历史记录');
        }
    }

    beginSection(key, pending) {
        this.section = key;
        this.pending = pending;
        this.finishedHere = new Set();
        this.loadFailed = false;
    }

    isWatched(src) {
        if (this.pending) return this.finishedHere.has(normalizeUrl(src));
        return this.watched.has(normalizeUrl(src));
    }

    async markCurrentWatched(page, src) {
        if (!src) return;
        const normalized = normalizeUrl(src);
        this.finishedHere?.add(normalized);
        if (this.watched.has(normalized)) return;
        this.watched.add(normalized);
        fs.appendFileSync(path.join(DATA_DIR, `${this.courseId}.txt`), normalized + '\n', 'utf-8');
        this.log('✅ 记录已刷视频');
    }

    async findUnwatchedVideo(page) {
        const currentSrc = await getVideoSrc(page);
        if (currentSrc && !this.isWatched(currentSrc) &&
            !await page.locator('.basic.active.complete .icon-video').count()) return true;

        const iconCount = await page.evaluate(() => {
            const active = document.querySelector('.oneline.ng-binding.active') || document.querySelector('.oneline.active');
            if (!active) return 0;
            const li = active.closest('li');
            if (!li) return 0;
            const icons = li.querySelectorAll('.icon-video');
            return icons ? icons.length : 0;
        });

        if (iconCount === 0) return false;
        this.log(`   🔎 ${iconCount} 个视频图标，逐个检查...`);

        for (let i = 0; i < iconCount; i++) {
            const before = await getVideoSrc(page);
            const clicked = await page.evaluate((index) => {
                const active = document.querySelector('.oneline.ng-binding.active') || document.querySelector('.oneline.active');
                if (!active) return;
                const li = active.closest('li');
                const icons = li.querySelectorAll('.icon-video');
                if (icons?.[index]) {
                    const icon = icons[index];
                    const block = icon.closest('.basic') || icon;
                    if (block.classList.contains('complete') || (block.classList.contains('active') && document.querySelector('video')?.currentSrc)) return false;
                    try { icon.scrollIntoView({ block: 'center' }); } catch {}
                    block.click();
                    return true;
                }
            }, i);

            if (!clicked) continue;
            try {
                await page.waitForFunction(old => {
                    const video = document.querySelector('video');
                    const src = video?.currentSrc || video?.src;
                    return !!src && src !== old && video.readyState >= 1;
                }, before, { timeout: 20000, polling: 150 });
            } catch (err) {
                if (err.name !== 'TimeoutError') throw err;
                this.loadFailed = true;
                this.log('视频加载超时，暂不记录完成');
                continue;
            }
            const src = await getVideoSrc(page);
            if (src && !this.isWatched(src)) {
                this.log(`   ✅ 第 ${i + 1} 个视频是新的`);
                return true;
            }
        }
        return false;
    }

    async playVideo(page, videoDebug = false) {
        let lastProgress = Date.now();
        let lastTime = -1;
        let quizCount = 0;
        const solvedQuizIds = new Set(); // 记录已破解的测验 ID，避免重复破解

        while (true) {
            if (await page.locator('#quizLayer').isVisible().catch(() => false)) {
                if (videoDebug) {
                    this.log('视频弹题，等待手动处理');
                    await page.locator('#quizLayer').waitFor({ state: 'hidden', timeout: 0 });
                    lastProgress = Date.now();
                    continue;
                }
                // 通过 input name 属性识别当前测验
                const quizId = await page.evaluate(() => {
                    const input = document.querySelector('#quizLayer input[name]');
                    return input ? input.name : null;
                });
                if (quizId && solvedQuizIds.has(quizId)) {
                    // 已破解过的测验重新出现，跳过
                } else {
                    this.log(`📝 视频内测验 #${++quizCount}`);
                    await handleVideoQuiz(page, this.log);
                    if (quizId) solvedQuizIds.add(quizId);
                }
                await page.waitForTimeout(1000);
            }

            const status = await page.evaluate(() => {
                const v = document.querySelector('video');
                if (!v) return { missing: true };

                v.muted = true;
                if (v.paused && !v.ended) v.play().catch(() => {});
                if (v.playbackRate !== 2.0) v.playbackRate = 2.0;

                return {
                    ended: v.ended, reason: 'ended',
                    currentTime: v.currentTime,
                    duration: v.duration,
                    paused: v.paused,
                    src: v.currentSrc || v.src
                };
            });

            if (status.missing) throw new Error('播放器已消失，未写入观看记录');
            if (status.currentTime > lastTime) {
                lastProgress = Date.now();
                lastTime = status.currentTime;
            } else if (Date.now() - lastProgress > 120000) {
                throw new Error('播放停滞超过 120 秒，未写入观看记录');
            }
            if (status.src && this.isWatched(status.src)) {
                return null;
            }
            if (status.ended) {
                this.log(`✅ 视频结束 (${status.reason})`);
                return status.src;
            }

            const dur = isNaN(status.duration) ? '...' : status.duration.toFixed(1);
            this.log(`   ▶️ ${status.currentTime.toFixed(1)} / ${dur}`);
            await page.waitForTimeout(2500);
        }
    }
}

async function handleVideoQuiz(page, log) {
    const layer = page.locator('#quizLayer');
    try {
        await layer.locator('input').first().waitFor({ state: 'attached', timeout: 3000 });
    } catch { return; }

    const inputs = await layer.locator('input').all();
    const submitBtn = layer.locator('button.btn-success');
    const n = inputs.length;
    log(`   🧩 ${n} 个选项，暴力破解...`);

    for (let i = 1; i < (1 << n); i++) {
        if (!await layer.isVisible().catch(() => false)) {
            log('   ✅ 测验通过');
            return;
        }
        for (let j = 0; j < n; j++) {
            const checked = await inputs[j].isChecked();
            if (((i >> j) & 1) !== (checked ? 1 : 0)) {
                await inputs[j].click({ force: true });
            }
        }
        await submitBtn.click();
        await page.waitForTimeout(500);
        if (!await layer.isVisible().catch(() => false)) {
            log(`   ✅ 破解成功 (${i.toString(2)})`);
            return;
        }
    }
    log('✅');
}

module.exports = { VideoTracker };
