const COLORS = [
    '\x1b[36m',  // cyan
    '\x1b[33m',  // yellow
    '\x1b[35m',  // magenta
    '\x1b[32m',  // green
    '\x1b[91m',  // bright red
    '\x1b[96m',  // bright cyan
    '\x1b[93m',  // bright yellow
    '\x1b[95m',  // bright magenta
];
const RESET = '\x1b[0m';

function createLogger(tag, colorIndex) {
    const color = COLORS[colorIndex % COLORS.length];
    const prefix = `${color}${tag}${RESET}`;
    return (...args) => console.log(prefix, ...args);
}

// 显式忽略一个预期内的失败：替代空 catch，保留“这里失败是允许的”这一意图，
// 需要排查时设 FUCKUOOC_DEBUG_IGNORED=1 即可看到全部被忽略的原因。
function ignoreReason(context, err) {
    if (process.env.FUCKUOOC_DEBUG_IGNORED !== '1') return;
    const detail = err && err.message
        ? String(err.message).split('\n')[0]
        : String(err);
    console.log(`· 已忽略（${context}）: ${detail}`);
}

module.exports = { createLogger, ignoreReason };
